import { focusManager } from '../../ui/FocusManager.js';
import { i18n } from '../../utils/i18n.js';
import { storage } from '../../utils/StorageService.js';

export const LibraryStartup = {
    _applyLibraryPreferences() {
        this._loadPersistedViewMode();
        this._loadPersistedSortMode();
        this._loadPersistedFilters();

        // An explicit favorites route overrides the stored filter on fresh and cached loads.
        if (this.params.IsFavorite === 'true') {
            this.state.filters = this.state.filters || {};
            this.state.filters.IsFavorite = true;
        }

        this._renderTabs();
        this._renderAlphaPicker();
        this._updateControlsVisibility();
        this._updateHeaderVisibility();
    },

    _prepareFreshLibrary() {
        this._applyLibraryPreferences();

        // Translate static UI labels
        i18n.translateDOM(this.el);

        // 2.5 Hydrate fixed UI strings
        i18n.translateDOM(this.el);

        // 3. Bind Events
        this._bindEvents();

        // 4. Handle Genre/Studio/Person Mode — set viewType synchronously FIRST so
        // _loadItems() (running in parallel below) sees the correct value immediately.
        // The API calls for the display title run concurrently with the items fetch.
        if (
            this.params.genreId ||
            this.params.studioId ||
            this.params.year ||
            this.params.personId ||
            this.params.tagName
        ) {
            this.state.viewType = 'Items';
        }
    },

    _finishLibraryStartup() {
        // If router provided pending navigation state (cache miss or fallback),
        // restore scroll/focus via NavigationState instead of blindly resetting to top.
        if (this._pendingNavState) {
            // Expand grid window to include target item and forward buffer rows
            const pending = this._pendingNavState;
            let targetId = null;
            if (pending.focusElementSelector) {
                const match = pending.focusElementSelector.match(/data-(?:item-)?id="([^"]+)"/);
                targetId = match ? match[1] : pending.focusElementSelector.replace(/^#/, '');
            }
            if (targetId && (pending.focusSectionName === 'library-grid' || !pending.focusSectionName)) {
                this._ensureGridWindowEncompassesItem(targetId, pending.focusElementIndex);
            } else if (targetId && pending.focusSectionName) {
                // Check if target section is a horizontal virtual row
                const sectionConfig = focusManager.getSectionConfig(pending.focusSectionName);
                const sectionContainer = sectionConfig ? sectionConfig.container : this.el;
                const virtualTrack = sectionContainer ? sectionContainer.querySelector('.row-items-track') : null;
                if (virtualTrack && virtualTrack.__virtualRow) {
                    virtualTrack.__virtualRow.ensureItemRendered(targetId);
                }
            }

            this.restoreScrollFocusWhenReady();
            // Safety fallback timer: guarantees loading overlay is unhidden if restoration
            // is skipped or takes unexpectedly long on slow network/hardware
            this._focusRestoreSafetyTimeout = setTimeout(() => {
                this.setLoading(false);
            }, 1000);
        } else {
            this._setupFocus();
            this.setLoading(false);
        }

        // Mark the page as rendered, fulfilling the Promise for NavigationState
        // to restore scroll/focus
        this.markReady();
    },

    _setupFocus() {
        // Clear stale focus memory from previously viewed libraries since all
        // library instances share section names like 'library-grid'
        focusManager.clearMemory('library-grid');
        focusManager.clearMemory('row-0');
        focusManager.clearMemory('library-tabs');
        focusManager.clearMemory('library-controls');
        focusManager.clearMemory('empty-state-btn');

        const collectionType = this.state.libraryInfo?.CollectionType;
        const autoFocusFirstItem = storage.getItem('pref:focusFirstItemLibrary') !== 'false';

        // If we have items loaded, default focus to the grid (first item) or first horizontal row
        if (autoFocusFirstItem && this.state.items && this.state.items.length > 0) {
            const isHorizontalLayout = this._usesLibraryRows();

            if (isHorizontalLayout) {
                this.setActiveSection('row-0');
            } else {
                this.setActiveSection('library-grid');
            }
            return;
        }

        // Determine start section fallback
        // For BoxSets, tabs are hidden, so start at Controls or Grid
        if (collectionType === 'boxsets' || collectionType === 'playlists') {
            // Try controls first (Sort/Filter), else Grid
            if (this.$('#library-controls')?.style.display !== 'none') {
                this.setActiveSection('library-controls');
            } else {
                this.setActiveSection('library-grid');
            }
        } else {
            // Standard views have tabs
            // Ensure tabs are actually visible?
            if (this.$('#library-tabs')?.style.display !== 'none') {
                this.setActiveSection('library-tabs');
            } else if (this._isSubView()) {
                this.setActiveSection('library-grid'); // Default subview focus
            } else if (this.$('#library-controls')?.style.display !== 'none') {
                // Fallback (e.g. if tabs hidden for some reason, but controls are present)
                this.setActiveSection('library-controls');
            } else {
                // Sub-views have both tabs and controls hidden
                this.setActiveSection('library-grid');
            }
        }
    }
};
