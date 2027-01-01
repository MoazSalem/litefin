import { router } from '../../core/Router.js';
import { focusManager } from '../../ui/FocusManager.js';
import { platformInfo } from '../../utils/PlatformInfo.js';
import { state } from '../../core/StateManager.js';
import { storage } from '../../utils/StorageService.js';
import { eventBus } from '../../core/EventBus.js';
import { log } from './LibraryConfig.js';

export const LibraryEvents = {
    _bindEvents() {
        this.$('#library-tabs')?.addEventListener('click', this._handleTabClick.bind(this));
        this.$('#btn-shuffle')?.addEventListener('click', this._handleShuffle.bind(this));
        this.$('#btn-sort')?.addEventListener('click', this._handleSort.bind(this));
        this.$('#btn-filter')?.addEventListener('click', this._handleFilter.bind(this));
        this.$('#btn-view-mode')?.addEventListener('click', this._handleViewMode.bind(this));
        this.$('#btn-quick-reset')?.addEventListener('click', this._handleResetFilters.bind(this));
        this.$('#alpha-picker')?.addEventListener('click', this._handleAlphaClick.bind(this));

        // Listen for dynamic alphabet selector position updates from settings
        if (!this._onAlphaPickerPositionChanged) {
            this._onAlphaPickerPositionChanged = () => {
                this._renderAlphaPicker();
                this._updateNavigation();
            };
            eventBus.on('alphaPickerPosition:changed', this._onAlphaPickerPositionChanged);
        }

        // Listen for dynamic library page size / unlimited infinite pagination changes
        if (!this._onLibraryPageSizeChanged) {
            this._onLibraryPageSizeChanged = (newSize) => {
                log.info(`Dynamic library page size update received: ${newSize}`);
                const isInfinite = newSize === 'unlimited';
                this.state.isInfinite = isInfinite;
                this.state.limit = isInfinite ? 100 : parseInt(newSize, 10) || 50;
                this.state.startIndex = 0;
                this.state.items = [];
                // Clear cached snapshot for this specific library view
                state.delete(this._getCacheKey());
                this._loadItems();
            };
            eventBus.on('pref:libraryPageSize', this._onLibraryPageSizeChanged);
            eventBus.on('pref:libraryPageSize:changed', this._onLibraryPageSizeChanged);
        }

        // Listen for dynamic alphabet quick-jump scroll mode toggles
        if (!this._onAlphaPickerScrollModeChanged) {
            this._onAlphaPickerScrollModeChanged = () => {
                this.state.scrollAlphaChar = null;
                this._renderAlphaPicker();
            };
            eventBus.on('pref:alphaPickerScrollMode:changed', this._onAlphaPickerScrollModeChanged);
        }

        // ---------------------------------------------------------------------
        // Dynamic Global Default Library View Mode & Columns Preference Listener
        // ---------------------------------------------------------------------
        // When user modifies default view mode or default items per row in Settings,
        // re-evaluate the active library layout ONLY if this library does not have
        // a custom view mode explicitly configured by the user.
        // ---------------------------------------------------------------------
        if (!this._onDefaultLibraryViewModeChanged) {
            this._onDefaultLibraryViewModeChanged = () => {
                log.info('Default library view layout preference changed in settings');

                // Determine whether current library or tab has an explicit custom preference
                const isTabSpecific = Boolean(this.state.viewType && this.state.viewType !== 'Items');
                const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';
                const tabStorageKey = isTabSpecific
                    ? `pref:library:viewMode:${this.state.libraryId}:${this.state.viewType}`
                    : null;
                const libStorageKey = isSeerr ? 'pref:seerr:viewMode' : `pref:library:viewMode:${this.state.libraryId}`;
                const hasCustomViewMode = Boolean(
                    (tabStorageKey && storage.getItem(tabStorageKey)) || storage.getItem(libStorageKey)
                );

                // If no custom view mode is set for this library, rehydrate and re-render grid
                if (!hasCustomViewMode) {
                    this._loadPersistedViewMode();
                    if (this.state.items && this.state.items.length > 0) {
                        this._renderGrid(this.state.items);
                    }
                }
            };
            eventBus.on('pref:defaultLibraryViewMode:changed', this._onDefaultLibraryViewModeChanged);
            eventBus.on('pref:defaultLibraryGridColumns:changed', this._onDefaultLibraryViewModeChanged);
        }

        // =========================================================================
        // BACKGROUND AND SCREEN SLEEP LIFECYCLE HANDLERS
        // =========================================================================
        // When the TV turns off the screen or the app is sent to the background,
        // save the full library state (including all lazy-loaded batches and active focus)
        // so that returning does not leave the collection incomplete.
        if (!this._onAppHidden) {
            this._onAppHidden = () => {
                this._cancelPosterResume();
                if (this._suspended) return;
                const focused = focusManager.getFocused();
                const sectionId = focusManager.getSectionForElement(focused);
                const focusItemId = focused?.dataset?.itemId || focused?.id || null;
                this._saveState(sectionId, focusItemId);
            };
            eventBus.on('app:hidden', this._onAppHidden);
        }

        // Re-affirm active focus when returning to foreground / waking from sleep
        if (!this._onAppVisible) {
            this._onAppVisible = () => {
                if (this._suspended) return;
                const current = focusManager.getFocused();
                if (!current || !document.contains(current)) {
                    this._setupFocus();
                }
                if (platformInfo.isWebOS) this._schedulePosterResume();
            };
            eventBus.on('app:visible', this._onAppVisible);
        }

        this.$('#btn-prev')?.addEventListener('click', () => this._handlePageChange(-1));
        this.$('#btn-next')?.addEventListener('click', () => this._handlePageChange(1));
        this.$('#btn-prev-top')?.addEventListener('click', () => this._handlePageChange(-1));
        this.$('#btn-next-top')?.addEventListener('click', () => this._handlePageChange(1));
        this.$('#btn-reset-filters')?.addEventListener('click', this._handleResetFilters.bind(this));

        // Modal Overlay Close
        this.$('#modal-overlay')?.addEventListener('click', (e) => {
            if (e.target.id === 'modal-overlay') this._closeModal();
        });

        // Horizontal Rows / Grid Content Selection
        // We handle both mousedown and click for snappy "instant-response" feel on Magic Remote.
        const content = this.$('#library-content');
        if (content) {
            let lastActivateTime = 0;
            const handleActivate = (e) => {
                const card = e.target.closest('.media-card');
                if (!card) {
                    // Check for genre header clicks
                    const headerBtn = e.target.closest('.header-focusable');
                    if (headerBtn) {
                        e.stopPropagation();
                        const genreId =
                            headerBtn.dataset.genreId || headerBtn.closest('.library-row')?.dataset?.genreId;
                        if (genreId) {
                            const now = Date.now();
                            if (now - lastActivateTime < 400) return;
                            lastActivateTime = now;

                            log.info('Navigating to Genre:', genreId);
                            let sectionId = null;
                            const rowAncestor = headerBtn.closest('.library-row');
                            if (rowAncestor && rowAncestor.id) {
                                sectionId = rowAncestor.id;
                            }
                            this._saveState(sectionId, headerBtn.id || headerBtn.dataset.id || genreId);
                            router.navigate(`/library/${this.state.libraryId}/genre/${genreId}`);
                        }
                    }
                    return;
                }

                if (card.dataset.itemId) {
                    const now = Date.now();
                    if (now - lastActivateTime < 400) return;
                    lastActivateTime = now;

                    e.stopPropagation();
                    const itemId = card.dataset.itemId;

                    let sectionId = null;
                    const gridAncestor = card.closest('#library-grid');
                    if (gridAncestor) {
                        sectionId = 'library-grid';
                    } else {
                        const rowAncestor = card.closest('.library-row');
                        if (rowAncestor && rowAncestor.id) {
                            sectionId = rowAncestor.id;
                        }
                    }

                    this._saveState(sectionId, itemId);

                    // Re-use logic from _handleGridClick or centralize it
                    this._handleGridClick(e, card);
                }
            };

            // Activate on click only so drag-scrolling and long-press hold gestures
            // on media cards can resolve before navigation fires.
            content.addEventListener('click', handleActivate);
        }
    }
};
