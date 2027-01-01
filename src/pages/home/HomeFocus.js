import { state } from '../../core/StateManager.js';
import { focusManager } from '../../ui/FocusManager.js';
import { scrollController } from '../../ui/ScrollController.js';
import { storage } from '../../utils/StorageService.js';

export const HomeFocus = {
    /**
     * Checks if it's safe to initialize focus based on whether the target row
     * has finished loading. This solves the race condition where the first rendered
     * row consumes the back-navigation state before the actual target row has loaded.
     */
    _checkFocusRestoration(rowId, success) {
        if (this._focusInitialized) return;

        const container = this.$('#home-rows');
        if (!container) return;

        const lastFocusedObj = state.get('home:lastFocusedItem');
        const legacyLastFocusedId = state.get('home:lastFocusedItemId');
        const targetRowId = lastFocusedObj ? lastFocusedObj.rowId : null;

        if (targetRowId || legacyLastFocusedId) {
            // If legacy ID is used without rowId, fallback to any success
            if (!targetRowId && success) {
                this._tryInitializeFocus(container);
                return;
            }

            if (rowId === targetRowId) {
                if (success) {
                    // Our target row just finished rendering!
                    this._tryInitializeFocus(container);
                } else {
                    // Target row failed or was empty. We can't restore to it.
                    // Clear the state so we fallback to the "first successful row" logic.
                    state.delete('home:lastFocusedItem');

                    // If any OTHER rows have already rendered successfully, focus one of them now.
                    const firstSection = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
                    if (firstSection) {
                        this._tryInitializeFocus(container);
                    }
                }
            }
        } else {
            // No target row, we just want to focus the top of the page.
            // Check if the physical top row in the DOM has finished loading.
            // (Empty/failed rows are removed, so firstElementChild is always the true top row).
            const firstRowNode = container.firstElementChild;
            if (firstRowNode && !firstRowNode.classList.contains('media-row--skeleton')) {
                this._tryInitializeFocus(container);
            }
        }
    },

    /**
     * Called after each row renders. On the FIRST successful render, this sets
     * up the initial focus state and handles back-navigation restoration.
     *
     * Using requestAnimationFrame ensures the DOM has been painted and
     * offsetParent is valid before we try to focus anything.
     *
     * @param {HTMLElement} container - The #home-rows container
     */
    _tryInitializeFocus(container) {
        this._focusInitialized = true; // Prevent double-initialization

        // [RACE CONDITION FIX] Capture and clear _pendingNavState synchronously!
        // The render pipeline yields via Promise (microtasks), so if data is cached,
        // the pipeline reaches Step 7 and calls NavigationState BEFORE this requestAnimationFrame
        // can clear the state. That leads to NavigationState firing a 50ms fallback timeout
        // which clobbers our correct focus back to "sidebar" or whatever just as the user
        // starts navigating.
        const pendingNav = this._pendingNavState;
        this._pendingNavState = null;

        // ── Store focus-restoration logic as a callback ────────────────────────
        // We do NOT set focus or hide the splash here. Instead we store a callback
        // that Step 7 will call from inside a rAF, AFTER all rows have finished
        // rendering. This guarantees the full page layout is stable before scroll
        // calculations are made and before the loading overlay is removed.
        this._pendingFocusRestore = () => {
            if (!this._isMounted) return;

            // ─── Try restoring focus from back-navigation ─────────────────────
            let lastFocusedObj = null;
            let legacyLastFocusedId = null;

            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                lastFocusedObj = state.get('home:lastFocusedItem');
                legacyLastFocusedId = state.get('home:lastFocusedItemId');
            }

            let restoredFocus = false;

            if (lastFocusedObj || legacyLastFocusedId) {
                const rawTargetId = lastFocusedObj ? lastFocusedObj.itemId : legacyLastFocusedId;
                const targetId = rawTargetId ? String(rawTargetId).replace(/-/g, '').toLowerCase() : null;
                // Mutable row identifier: reassigned if card is located in a different virtual row
                let targetRowId = lastFocusedObj ? lastFocusedObj.rowId : null;

                let savedCard = null;

                // Try the specific row first (faster lookup)
                if (targetRowId) {
                    const rowEntry = this._rowRegistry.get(targetRowId);
                    if (rowEntry && rowEntry.virtualRow) {
                        savedCard = rowEntry.virtualRow.ensureItemRendered(targetId);
                    }
                }

                // Fall back to a search across all registered virtual rows
                if (!savedCard) {
                    for (const [rowId, rowEntry] of this._rowRegistry.entries()) {
                        if (rowEntry.virtualRow) {
                            const node = rowEntry.virtualRow.ensureItemRendered(targetId);
                            if (node) {
                                savedCard = node;
                                targetRowId = rowId;
                                break;
                            }
                        }
                    }
                }

                // Fall back to a global DOM query for non-virtual cards
                if (!savedCard) {
                    savedCard = Array.from(container.querySelectorAll('.media-card')).find(
                        (card) =>
                            String(card.dataset.itemId || '')
                                .replace(/-/g, '')
                                .toLowerCase() === targetId
                    );
                }

                // Resolve the restoration target BEFORE scrolling or applying .focused
                let focusTargetCard = null;
                let focusRowId = null;

                if (savedCard) {
                    const rowEntry = this._getRowEntryForCard(savedCard);
                    if (rowEntry) {
                        focusTargetCard = savedCard;
                        focusRowId = rowEntry.descriptor.id;
                    }
                } else if (targetRowId) {
                    // Card was virtualized out — restore via index lookup
                    const rowEntry = this._rowRegistry.get(targetRowId);
                    if (rowEntry && rowEntry.virtualRow) {
                        const node = rowEntry.virtualRow.ensureItemRendered(targetId);
                        if (node) {
                            focusTargetCard = node;
                            focusRowId = targetRowId;
                        }
                    }
                }

                // Always clear the saved state after consuming it
                state.delete('home:lastFocusedItem');
                state.delete('home:lastFocusedItemId');

                // ====================================================================
                // Restore captured scrollTop BEFORE focusElement() dirties .focused
                // ====================================================================
                // Snapping vertical scroll first ensures ScrollController reads clean
                // layout metrics while passing skipVerticalScroll: true to focusElement()
                // preserves pendingNav.scrollTop and performs horizontal centering only.
                // Since this._pendingNavState was cleared above, restoreScrollFocusWhenReady()
                // remains a no-op later in the pipeline.
                // ====================================================================
                if (focusTargetCard && focusRowId) {
                    const hasSavedScroll = Boolean(pendingNav && pendingNav.scrollTop > 0);
                    if (hasSavedScroll) {
                        const scrollContainer = this.$('.page-content');
                        if (scrollContainer) {
                            scrollController.smoothScrollTo(scrollContainer, pendingNav.scrollTop, 0, 'vertical');
                        }
                    }

                    this.setActiveSection(`home-row-${focusRowId}`, false);
                    focusManager.focusElement(focusTargetCard, {
                        instantScroll: true,
                        skipVerticalScroll: hasSavedScroll
                    });
                    restoredFocus = true;
                }
            } else if (storage.getItem('pref:disableFocusRestore') === 'true') {
                // Clean up any stale saved state from before the toggle was turned on
                state.delete('home:lastFocusedItem');
                state.delete('home:lastFocusedItemId');
            }

            // ─── Default: focus initial landing target (hero carousel vs first row) ───
            if (!restoredFocus) {
                // Read the user's initial focus landing preference (defaults to 'first-row')
                const initialFocusPref = storage.getItem('pref:homeInitialFocus') || 'first-row';
                const hasHero = focusManager.getSectionConfig('home-hero') && this.$('#hero-carousel-container');

                // Helper to attempt focusing the first interactive card in the first rendered content row
                const focusFirstRowCard = () => {
                    const firstSection = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
                    if (firstSection) {
                        const rowId = firstSection.getAttribute('data-row-id');
                        const firstCard = firstSection.querySelector('.media-card');

                        // Always ensure activeSection and focusedElement point to the same row item.
                        // Synchronizes activeSection and focusedElement across viewport updates.
                        if (firstCard) {
                            this.setActiveSection(`home-row-${rowId}`, false);
                            focusManager.focusElement(firstCard, { instantScroll: true });
                            return true;
                        }
                    }
                    return false;
                };

                // Helper to attempt focusing the hero carousel section
                const focusHero = () => {
                    if (hasHero) {
                        this.setActiveSection('home-hero', false);
                        focusManager.focusElement(this.$('#hero-carousel-container'), { instantScroll: true });
                        return true;
                    }
                    return false;
                };

                // Branch according to the user's initial focus preference
                if (initialFocusPref === 'first-row') {
                    // When the user prefers first-row, prioritize the topmost content row
                    if (!focusFirstRowCard()) {
                        // Fallback to hero carousel if rows failed or have no cards
                        if (!focusHero()) {
                            this.setActiveSection('sidebar');
                        }
                    }
                } else {
                    // Default behavior: Prioritize the hero carousel if a home-hero section exists
                    if (!focusHero()) {
                        if (!focusFirstRowCard()) {
                            this.setActiveSection('sidebar');
                        }
                    }
                }
            }
        };
    },

    /**
     * Fallback to recover homepage focus if a modal dialog was closed and left
     * the homepage with no valid or attached focused element.
     * @private
     */
    _restoreHomepageFocusFallback() {
        if (!this._isMounted) return;

        const initialFocusPref = storage.getItem('pref:homeInitialFocus') || 'first-row';
        const hasHero = focusManager.getSectionConfig('home-hero') && this.$('#hero-carousel-container');
        const container = this.$('#home-rows');

        // Helper to attempt focusing the first rendered row
        const focusFirstRowCard = () => {
            if (container) {
                const firstSection = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
                if (firstSection) {
                    const rowId = firstSection.getAttribute('data-row-id');
                    const firstCard = firstSection.querySelector('.media-card');
                    if (firstCard) {
                        this.setActiveSection(`home-row-${rowId}`, false);
                        focusManager.focusElement(firstCard, { instantScroll: true });
                        return true;
                    }
                }
            }
            return false;
        };

        // Helper to attempt focusing the hero carousel
        const focusHero = () => {
            if (hasHero) {
                this.setActiveSection('home-hero', false);
                focusManager.focusElement(this.$('#hero-carousel-container'), { instantScroll: true });
                return true;
            }
            return false;
        };

        // Branch according to configured initial focus preference
        if (initialFocusPref === 'first-row') {
            if (focusFirstRowCard()) return;
            if (focusHero()) return;
        } else {
            if (focusHero()) return;
            if (focusFirstRowCard()) return;
        }

        // 3. Fall back to the navigation sidebar
        this.setActiveSection('sidebar');
    }
};
