import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { log } from '../LibraryConfig.js';

export const GenreGrid = {
    _renderGenreGrid(section, headerHtml, listId, contentHtml) {
        section.innerHTML = `
                    ${headerHtml}
                    <div class="genre-grid-items" id="${listId}">
                        ${contentHtml}
                    </div>
                `;
    },

    _moveInGenreGrid(section, direction, currentElement) {
        if (direction === 'up' && currentElement?.classList.contains('media-card')) {
            // Check if there's ANY card above this one (spatially)
            const currentRect = currentElement.getBoundingClientRect();
            const cards = Array.from(section.querySelectorAll('.media-card'));
            const hasCardAbove = cards.some((card) => {
                if (card === currentElement) return false;
                const cardRect = card.getBoundingClientRect();
                // Card is above if its center Y is at least 10px higher
                return cardRect.top + cardRect.height / 2 < currentRect.top + currentRect.height / 2 - 10;
            });

            // If no card above, navigate to header
            if (!hasCardAbove) {
                const headerBtn = section.querySelector('.header-focusable');
                if (headerBtn) {
                    focusManager.focusElement(headerBtn);
                    return true; // Handled
                }
            }
        }
        return false;
    },

    async _fetchGenreItems(genreId, listId) {
        const listContainer = this.$(`#${listId}`);
        if (!listContainer) return;

        try {
            // Determine item types based on library collection type
            const collectionType = this.state.libraryInfo?.CollectionType;
            let includeItemTypes = 'Movie,Series'; // Default

            if (collectionType === 'tvshows') {
                includeItemTypes = 'Series'; // Only show series, not seasons or episodes
            } else if (collectionType === 'movies') {
                includeItemTypes = 'Movie'; // Only movies
            } else if (collectionType === 'musicvideos') {
                includeItemTypes = 'MusicVideo';
            }

            const result = await api.getItems({
                ParentId: this.state.libraryId,
                GenreIds: genreId,
                Limit: 10,
                Fields: 'ProductionYear',
                IncludeItemTypes: includeItemTypes,
                Recursive: true,
                SortBy: 'Random' // Randomize to make it look interesting?
            });

            const items = result.Items || [];

            if (items.length === 0) {
                log.info(`Row "${listId}" is empty, hiding row...`);

                // HIDE the entire row completely
                const rowSection = listContainer.closest('.media-row');
                if (rowSection) {
                    rowSection.style.display = 'none';
                }

                // Clear the list container (removes skeleton loaders)
                listContainer.innerHTML = '';

                // Note: We no longer need to manually patch navigation!
                // FocusManager._leaveSection now auto-skips sections with no focusables
                // Note: We no longer need to manually patch navigation!
                // FocusManager._leaveSection now auto-skips sections with no focusables

                return;
            }

            const isMusicGenre =
                this.state.libraryInfo?.CollectionType === 'music' || this.state.viewType === 'MusicGenres';
            const html = items
                .map((item) =>
                    // ==========================================================
                    // Sub-Grid Item Rendering
                    // ==========================================================
                    // These genre category row items are rendered as a vertical grid
                    // (.genre-grid-items), so they must use isGrid: true to avoid
                    // horizontal expansions that would overlap column siblings.
                    // Music genres use square cards; other libraries keep posters.
                    // ==========================================================
                    CardRenderer.createCardHtml(item, {
                        isLandscape: false, // Genres usually mix, but mostly posters
                        type: isMusicGenre ? 'square' : 'poster',
                        isGrid: true
                    })
                )
                .join('');

            listContainer.innerHTML = html;

            // Lazy Load Images for this new row
            lazyLoader.observe(listContainer);

            // Trigger fade-in animation by adding 'loaded' class
            // NOTE: Removed per-card staggered animation delays (index * 50ms)
            // which caused significant rendering lag on TV devices
            const rowSection = listContainer.closest('.media-row');
            if (rowSection) {
                rowSection.classList.add('loaded');
            }

            // Invalidate FocusManager cache so it re-queries the new elements
            focusManager.invalidateCache(listId);
        } catch (e) {
            log.error('Failed to load genre items', e);
            // Hide row on error too
            const rowSection = listContainer?.closest('.media-row');
            if (rowSection) {
                rowSection.style.display = 'none';
            }
        }
    }
};
