import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { i18n } from '../../../utils/i18n.js';
import { log } from '../LibraryConfig.js';

export const LetterJump = {
    /**
     * =========================================================================
     * SCROLL TO LETTER (Alphabet Quick-Jump in Unlimited Scroll Mode)
     * =========================================================================
     * In unlimited mode, smoothly glides the viewport directly to the exact
     * letter section using mathematically precise server offsets and real DOM
     * geometry. Retargets seamlessly if the user rapidly scrubs across letters,
     *
     * Eliminates "letter above" issues by aligning to the exact DOM card rect
     * and guarantees no dropped clicks via sequence tokens.
     *
     * @param {string} char - Target character ('#' or 'A'-'Z')
     * =========================================================================
     */
    async _scrollToLetter(char) {
        if (!char || this._isDestroyed) return;

        // Sequence token to handle rapid user clicks without dropping or racing
        const currentSeq = ++this._scrollLetterSeq;

        // Visual feedback on the alphabet picker buttons immediately
        this.state.scrollAlphaChar = char;
        const allBtns = this.$('#alpha-picker')?.querySelectorAll('.alpha-btn');
        allBtns?.forEach((b) => b.classList.toggle('active', b.dataset.char === char));

        // Set target scroll letter lock so intermediate scroll events don't flicker the highlight
        this._targetScrollLetter = char;

        const grid = this.$('#library-grid');
        const scrollContainer = this.$('#library-scroll-container') || this.el?.querySelector('.page-content');
        if (!grid || !scrollContainer) return;

        const columns = this.state._gridColumns || 7;
        const isListView = this.state.viewMode === 'list';
        const ROWS_BELOW = isListView ? 20 : 10;

        // ---------------------------------------------------------------------
        // STEP 1: Determine exact 0-based target index in the full library
        // ---------------------------------------------------------------------
        let targetIndex = -1;

        if (char === '#') {
            targetIndex = 0;
        } else if (this._letterOffsetCache && this._letterOffsetCache.has(char)) {
            targetIndex = this._letterOffsetCache.get(char);
        } else if (this._lastFetchContext?.params) {
            try {
                this._showInfiniteLoading(true);

                const countParams = {
                    ...this._lastFetchContext.params,
                    SortBy: 'SortName',
                    SortOrder: 'Ascending',
                    NameLessThan: char,
                    Limit: 0,
                    EnableTotalRecordCount: true
                };
                delete countParams.StartIndex;
                delete countParams.NameStartsWith;

                let countRes = null;
                if (this._lastFetchContext.viewType === 'AlbumArtists') {
                    countRes = await api.getAlbumArtists(countParams);
                } else if (this._lastFetchContext.viewType === 'Artists') {
                    countRes = await api.getMusicArtists(countParams);
                } else {
                    countRes = await api.getItems(countParams);
                }

                if (countRes && typeof countRes.TotalRecordCount === 'number') {
                    targetIndex = countRes.TotalRecordCount;
                    if (!this._letterOffsetCache) this._letterOffsetCache = new Map();
                    this._letterOffsetCache.set(char, targetIndex);
                }
            } catch (err) {
                log.warn('Failed to query letter offset from server:', err);
            } finally {
                this._showInfiniteLoading(false);
            }
        }

        // Check if a newer letter click arrived while we were querying the server
        if (currentSeq !== this._scrollLetterSeq || this._isDestroyed) return;

        // Fallback: If server offset query failed, scan currently loaded items using normalized characters
        if (targetIndex < 0) {
            targetIndex = this._findTargetCharIndex(this.state.items, char);
        }

        // ---------------------------------------------------------------------
        // STEP 2: Fetch missing items up to targetIndex + healthy forward buffer
        // ---------------------------------------------------------------------
        // When jumping to a letter, ensure we have at least 6-8 full rows loaded
        // AFTER the target card so the viewport below it is fully populated with media.
        const forwardBuffer = (ROWS_BELOW + 4) * columns;
        const minItemsNeeded = targetIndex + forwardBuffer;

        if (
            targetIndex >= 0 &&
            this.state.items.length < minItemsNeeded &&
            this.state.items.length < (this.state.totalRecordCount || 0)
        ) {
            this._showInfiniteLoading(true);
            try {
                const batchSize = this.state.limit || 100;
                const needed = Math.max(batchSize, minItemsNeeded - this.state.items.length + batchSize);
                const fetchedItems = await this._fetchItemsBatch(this.state.items.length, needed);

                // Check again for newer letter request before modifying state
                if (currentSeq !== this._scrollLetterSeq || this._isDestroyed) return;

                if (fetchedItems && fetchedItems.length > 0) {
                    this.state.items = this.state.items.concat(fetchedItems);
                    const collectionType = this.state.libraryInfo?.CollectionType;
                    if ((collectionType === 'playlists' || collectionType === 'boxsets') && fetchedItems.length > 0) {
                        await this._enrichCollectionItems(fetchedItems, collectionType);
                    }
                }

                const countIndicator = this.$('#count-indicator');
                if (countIndicator) {
                    const total = this.state.totalRecordCount || this.state.items.length;
                    countIndicator.textContent = i18n.t('ListPaging', [1, this.state.items.length, total]);
                }
            } catch (err) {
                log.warn('Error fetching items for letter jump:', err);
            } finally {
                this._showInfiniteLoading(false);
            }
        }

        // Final cancellation check before DOM reconstruction
        if (currentSeq !== this._scrollLetterSeq || this._isDestroyed) return;

        // Clamp targetIndex within loaded bounds
        if (targetIndex < 0 || targetIndex >= this.state.items.length) {
            targetIndex = Math.max(0, Math.min(targetIndex, this.state.items.length - 1));
        }

        // ---------------------------------------------------------------------
        // STEP 3: Reposition recycled virtual row pool around target row
        // ---------------------------------------------------------------------
        // Calculate the target row coordinate and compute the total required
        // pixel height for the entire collection geometry upfront.
        const targetRow = Math.floor(targetIndex / columns);
        const rowHeight = this.state.gridCardRowHeight || this._measureGridRowHeight(grid, columns) || 350;
        const totalRows = Math.ceil(this.state.items.length / columns);

        // Keep container height strictly synchronized with total items
        grid.style.height = `${totalRows * rowHeight}px`;

        /*
         * Recycle and populate virtual rows to position targetRow firmly
         * within the active rendered window. For jumps across distant letter
         * boundaries, _syncVirtualGrid detects the large row delta and executes
         * a clean single-pass batch re-index without destroying or recreating
         * DOM row nodes.
         */
        this._syncVirtualGrid(targetRow, targetIndex);

        // Invalidate spatial navigation cache so FocusManager recognizes newly mapped cards
        focusManager.invalidateCache('library-grid');

        // ---------------------------------------------------------------------
        // STEP 4: Smoothly glide viewport to target position using exact DOM coordinates
        // ---------------------------------------------------------------------
        let targetScrollTop = 0;

        // Ensure bottom scroll clearance is active so any row can scroll fully to the top
        if (this.state.isInfinite && grid.style.paddingBottom !== 'calc(100vh - 250px)') {
            grid.style.paddingBottom = 'calc(100vh - 250px)';
        }

        // Query active cards rendered in the virtualized grid viewport
        const allCards = grid.querySelectorAll('.media-card');
        const cardDomIndex = targetIndex - this.state.gridWindowStart;

        // Eagerly force-load posters for visible and upcoming cards (target row + forward buffer)
        // so media appears instantly without waiting on IntersectionObserver
        const visibleEnd = Math.min(allCards.length, Math.max(0, cardDomIndex) + columns * 4);
        for (let i = Math.max(0, cardDomIndex - columns); i < visibleEnd; i++) {
            const img = allCards[i].querySelector('img[data-src]');
            if (img) lazyLoader.forceLoad(img);
        }
        // Resolve target card either by computed index offset or unique item identifier
        let targetCard =
            cardDomIndex >= 0 && cardDomIndex < allCards.length
                ? allCards[cardDomIndex]
                : grid.querySelector(`.media-card[data-item-id="${this.state.items[targetIndex]?.Id}"]`);

        // Millimeter-precise alignment: anchor the target card's row firmly at the top of the viewport
        if (targetCard) {
            const cardRect = targetCard.getBoundingClientRect();
            const containerRect = scrollContainer.getBoundingClientRect();
            // Position card top 20px below container top (clean margin for poster glow/shadow)
            targetScrollTop = Math.max(
                0,
                Math.round(scrollContainer.scrollTop + (cardRect.top - containerRect.top) - 20)
            );
        } else {
            // Robust fallback: traverse parent hierarchy to calculate exact grid top relative to scrollContainer
            let gridTop = 0;
            let el = grid;
            while (el && el !== scrollContainer) {
                gridTop += el.offsetTop || 0;
                el = el.offsetParent;
            }
            targetScrollTop = Math.max(0, Math.round(gridTop + targetRow * rowHeight - 20));
            if (allCards.length > 0) {
                targetCard = allCards[0];
            }
        }

        // Cache last known positions for spatial focus tracking
        this._lastGridScrollTop = targetScrollTop;
        this._lastFocusItemIndex = targetIndex;

        // Execute smooth fluid scroll animation to target offset
        scrollController.smoothScrollTo(scrollContainer, targetScrollTop, 250, 'vertical');

        /* -----------------------------------------------------------------
         * Direct Focus Hand-off:
         * Immediately focuses the target card with skipScroll: true so the
         * fluid scroll animation glides seamlessly while giving the
         * user immediate D-pad and action control over the item.
         * ----------------------------------------------------------------- */
        if (targetCard) {
            focusManager.focusElement(targetCard, { skipScroll: true });
        }
    },

    /**
     * =========================================================================
     * GET ITEM SORT CHAR
     * =========================================================================
     * Extracts the normalized first comparison character from an item for alphabet
     * rail indexing and quick-jump positioning.
     *
     * Jellyfin Server Collation Rules:
     * - Uses server-calculated SortName first (which preserves special characters
     *   such as brackets, parentheses, and punctuation at the start of titles).
     * - If SortName was not returned, strips common leading articles ("The ", "A ", "An ")
     *   from Name as a client-side fallback.
     * - Leading non-alphabetic characters (e.g. parentheses "(T)Raumschiff", brackets
     *   "[REC]", punctuation, numbers) are NOT stripped: in Jellyfin's ascending collation
     *   they sort before 'A' and belong to the '#' bucket.
     *
     * @param {Object} item - Media item object
     * @returns {string} Normalized uppercase character ('A'-'Z' or '#')
     * =========================================================================
     */
    _getItemSortChar(item) {
        if (!item) return '';

        // Prioritize server-calculated SortName, falling back to Name
        let name = (item.SortName || item.Name || '').trim();

        // If SortName was not provided by the API, strip common English leading articles
        if (!item.SortName && name) {
            const match = name.match(/^(the|a|an)\s+/i);
            if (match) {
                name = name.slice(match[0].length).trim();
            }
        }

        if (!name) return '#';

        // Extract first character and strip combining diacritics/accents (e.g., 'É' -> 'E')
        const firstChar = name
            .charAt(0)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toUpperCase();

        // Any non-alphabetic character (numbers, brackets, punctuation, symbols) belongs to '#'
        if (firstChar < 'A' || firstChar > 'Z') {
            return '#';
        }

        return firstChar;
    },

    /**
     * =========================================================================
     * FIND TARGET CHAR INDEX
     * =========================================================================
     * Fallback scanner that locates the first item matching or following the
     * target letter in the currently loaded items array.
     *
     * @param {Array} items - Array of loaded library items
     * @param {string} char - Target character ('#' or 'A'-'Z')
     * @returns {number} 0-based index in items, or -1 if not found
     * =========================================================================
     */
    _findTargetCharIndex(items, char) {
        if (!items || !items.length) return -1;

        if (char === '#') {
            // Locate the first item categorized under '#' (numbers, symbols, brackets)
            const idx = items.findIndex((item) => {
                const firstChar = this._getItemSortChar(item);
                return firstChar === '#' || (firstChar && (firstChar < 'A' || firstChar > 'Z'));
            });
            return idx !== -1 ? idx : 0;
        }

        const targetChar = char.toUpperCase();

        // 1. Direct match: first item starting with this letter
        const exactIdx = items.findIndex((item) => {
            return this._getItemSortChar(item) === targetChar;
        });
        if (exactIdx !== -1) return exactIdx;

        // 2. Nearest successor match: first item starting with a letter greater than target
        const nextIdx = items.findIndex((item) => {
            const firstChar = this._getItemSortChar(item);
            return firstChar >= 'A' && firstChar <= 'Z' && firstChar > targetChar;
        });

        return nextIdx;
    }
};
