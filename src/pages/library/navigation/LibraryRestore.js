import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import { storage } from '../../../utils/StorageService.js';
import { log } from '../LibraryConfig.js';

export const LibraryRestore = {
    _getSavedLibraryState(cacheKey) {
        // --------------------------------------------------------------------
        // ACTIVE PAGE SIZE SETTING VALIDATION
        // Resolve the active page limit and infinite pagination settings from
        // storage so we can detect configuration changes made in Settings.
        // --------------------------------------------------------------------
        const { activeIsInfinite, activeLimit } = this._activePageSize();

        // State Rehydration Check
        // Priority 1: Check memory state cache for full rehydration
        let savedState = state.get(cacheKey);

        // Invalidate stale memory cache if limit or infinite pagination mode has changed
        if (savedState && savedState.stateData) {
            const cachedLimit = savedState.stateData.limit;
            const cachedIsInfinite = savedState.stateData.isInfinite;
            // Detect if limit or mode was modified while away from this page
            if (cachedLimit !== activeLimit || cachedIsInfinite !== activeIsInfinite) {
                log.info(
                    `Invalidating cached library state due to limit mismatch: cached=${cachedLimit} (infinite=${cachedIsInfinite}) vs active=${activeLimit} (infinite=${activeIsInfinite})`
                );
                state.delete(cacheKey);
                savedState = null;
            }
        }

        // Priority 2: Fallback to items restored via navigation history
        // If the route was restored or re-entered and items were preserved in state,
        // construct a synthetic savedState so the page rehydrates instead of dropping lazy-loaded items
        if (!savedState && this.state.items && this.state.items.length > 0) {
            // Verify navigation items match current page size configuration
            if (this.state.limit === activeLimit && this.state.isInfinite === activeIsInfinite) {
                // Extract target item ID from CSS selector if present (e.g. data-item-id="...")
                let fallbackItemId = null;
                if (this._pendingNavState?.focusElementSelector) {
                    const match = this._pendingNavState.focusElementSelector.match(/data-(?:item-)?id="([^"]+)"/);
                    fallbackItemId = match ? match[1] : this._pendingNavState.focusElementSelector.replace(/^#/, '');
                }

                savedState = {
                    stateData: this.state,
                    focusSectionId: this._pendingNavState?.focusSectionName || 'library-grid',
                    focusItemId: fallbackItemId
                };
            } else {
                // Discard stale item collection if page limit setting changed
                log.info(
                    `Discarding navigation-restored items due to limit mismatch: restored=${this.state.limit} vs active=${activeLimit}`
                );
                this.state.items = [];
                this.state.totalRecordCount = 0;
                this.state.limit = activeLimit;
                this.state.isInfinite = activeIsInfinite;
            }
        }
        return savedState;
    },

    _restoreLibraryState(savedState, cacheKey) {
        // Merge cached state properties
        Object.assign(this.state, savedState.stateData);

        // Restore the server query context. This path bypasses _loadItems(),
        // which is the only place it is built, and letter jumps / infinite
        // batch fetching both depend on it.
        if (savedState.lastFetchContext) {
            this._lastFetchContext = savedState.lastFetchContext;
        }
        this._applyLibraryPreferences();
        i18n.translateDOM(this.el);
        this._bindEvents();

        // Alphabet selector position updates are bound centrally in _bindEvents()

        // =========================================================================
        // FAVORITES TITLE DECORATION (CACHE)
        // =========================================================================
        // If we are displaying favorite-filtered items, prepend "Favorites"
        // to the page title to provide clear contextual feedback.
        // =========================================================================
        let title = this.state.libraryInfo?.Name || this.title;
        if (this.params.IsFavorite === 'true') {
            title = `${i18n.t('Favorites') || 'Favorites'} - ${title}`;
        }

        this.$('#library-title').textContent = title;
        this.title = title;

        // 2. Hide loading skeleton, show correct container
        const isHorizontalLayout = this._usesLibraryRows();

        const rowsContainer = this.$('#library-rows');
        const grid = this.$('#library-grid');

        if (!isHorizontalLayout) {
            if (rowsContainer) rowsContainer.style.display = 'none';
            if (grid) grid.style.display = '';
            this._renderGrid(this.state.items);
        } else {
            if (rowsContainer) rowsContainer.style.display = '';
            if (grid) grid.style.display = 'none';
            this._renderHorizontalRows(this.state.items);
        }

        this._updatePaginationUI();

        // ------------------------------------------------------------------
        // Keep loading overlay active during focus restoration so the user
        // does not see an intermediate focus snap or jump from page top.
        // ------------------------------------------------------------------

        // 3. Restore Focus
        // Mark restoration active so intermediate scroll events and layout shifts
        // do not trigger eviction or window sync before focus has landed
        this._isRestoringFocus = true;

        requestAnimationFrame(() => {
            let restoredFocus = false;
            const targetId = storage.getItem('pref:disableFocusRestore') === 'true' ? null : savedState.focusItemId;
            const sectionId =
                storage.getItem('pref:disableFocusRestore') === 'true' ? null : savedState.focusSectionId;

            if (targetId && sectionId) {
                const sectionConfig = focusManager.getSectionConfig(sectionId);
                const sectionContainer = sectionConfig ? sectionConfig.container : this.el;

                // Ensure the target item AND forward buffer rows ahead of it
                // are fully rendered into the DOM so the screen below the focused
                // card is populated rather than blank.
                const itemIndex = this._ensureGridWindowEncompassesItem(targetId);

                // For horizontal media rows (Suggestions / Upcoming), ensure target item and forward buffer are rendered
                const virtualTrack = sectionContainer ? sectionContainer.querySelector('.row-items-track') : null;
                if (virtualTrack && virtualTrack.__virtualRow) {
                    virtualTrack.__virtualRow.ensureItemRendered(targetId);
                }

                // =========================================================================
                // TWO-PHASE LAYOUT FLUSH (TIZEN / WEBKIT DOM SETTLE)
                // =========================================================================
                // When cards are injected via insertAdjacentHTML, WebKit has not calculated
                // their layout geometries (offsetParent, offsetTop, and bounding rects).
                // Calling focusElement in the same tick causes ScrollController to read an
                // offsetTop of 0, instantly snapping scrollTop to 0 and triggering bottom
                // eviction in _syncGridWindow, destroying the target card.
                // A second requestAnimationFrame flushes layout so geometry is 100% stable.
                // =========================================================================
                requestAnimationFrame(() => {
                    const savedElement = sectionContainer.querySelector(
                        `[data-item-id="${targetId}"], [data-id="${targetId}"], [id="${targetId}"]`
                    );

                    if (savedElement) {
                        this.setActiveSection(sectionId, false);
                        focusManager.focusElement(savedElement, { instantScroll: true });
                        restoredFocus = true;
                    }

                    // If element was not found in DOM, fallback to standard section setup
                    if (!restoredFocus) {
                        this._setupFocus();
                    }

                    // Evict state entry once consumed to prevent stale reapplications
                    state.delete(cacheKey);
                    this._pendingNavState = null;

                    // Reveal page and remove loading overlay once focus has securely landed
                    this.setLoading(false);
                    this.markReady();

                    // Release restoration guard on the following frame once layout has stabilized
                    requestAnimationFrame(() => {
                        this._isRestoringFocus = false;
                        // Synchronize sliding window and alphabet position to newly focused item
                        if (itemIndex >= 0) {
                            const grid = this.$('#library-grid');
                            const columns = this.state._gridColumns || 7;
                            const currentRow = Math.floor(itemIndex / columns);
                            this._syncGridWindow(grid, this.state.items, columns, currentRow, itemIndex);
                        }
                    });
                });
                return;
            }

            if (!restoredFocus) {
                this._setupFocus();
            }

            state.delete(cacheKey);
            this._pendingNavState = null;
            this.setLoading(false);
            this.markReady();
            this._isRestoringFocus = false;
        });
    }
};
