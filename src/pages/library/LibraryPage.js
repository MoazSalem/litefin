import '../../styles/library.css';
import '../../styles/library_rows.css';

import Page from '../Page.js';
import { platformInfo } from '../../utils/PlatformInfo.js';
import { composePage } from '../details/shared/ComposePage.js';

import { LibrarySession } from './LibrarySession.js';
import { LibraryRoute } from './LibraryRoute.js';
import { LibraryStartup } from './LibraryStartup.js';
import { LibraryCleanup } from './LibraryCleanup.js';
import { LibraryView } from './LibraryView.js';
import { LibraryEvents } from './LibraryEvents.js';
import { LibraryTabs } from './LibraryTabs.js';
import { LibraryActions } from './LibraryActions.js';
import { LibraryHeader } from './LibraryHeader.js';
import { LibraryLoadLayout } from './LibraryLoadLayout.js';

import { LibraryInfo } from './data/LibraryInfo.js';
import { LibraryPreferences } from './data/LibraryPreferences.js';
import { InfiniteLoading } from './data/InfiniteLoading.js';
import { SeerrLibrary } from './data/SeerrLibrary.js';
import { LibraryQuery } from './data/LibraryQuery.js';
import { CollectionItems } from './data/CollectionItems.js';
import { LibraryLoading } from './data/LibraryLoading.js';

import { LibraryRows } from './rows/LibraryRows.js';
import { LibraryVirtualRow } from './rows/LibraryVirtualRow.js';
import { GenreGrid } from './rows/GenreGrid.js';
import { GenreRows } from './rows/GenreRows.js';
import { UpcomingRows } from './rows/UpcomingRows.js';
import { MusicSuggestions } from './rows/MusicSuggestions.js';
import { VideoSuggestions } from './rows/VideoSuggestions.js';

import { LibraryColumns } from './grid/LibraryColumns.js';
import { PosterPrefetch } from './grid/PosterPrefetch.js';
import { LibraryGrid } from './grid/LibraryGrid.js';
import { EmptyGrid } from './grid/EmptyGrid.js';
import { GridRows } from './grid/GridRows.js';
import { GridNavigation } from './grid/GridNavigation.js';
import { GridCards } from './grid/GridCards.js';
import { GridWindow } from './grid/GridWindow.js';
import { GridRecycling } from './grid/GridRecycling.js';
import { GridPosters } from './grid/GridPosters.js';

import { LibraryRestore } from './navigation/LibraryRestore.js';
import { LibraryNavigation } from './navigation/LibraryNavigation.js';
import { LibraryKeepAlive } from './navigation/LibraryKeepAlive.js';
import { LibraryPagination } from './navigation/LibraryPagination.js';
import { AlphaPicker } from './navigation/AlphaPicker.js';
import { LetterJump } from './navigation/LetterJump.js';

import { ViewModeModal } from './dialogs/ViewModeModal.js';
import { SortModal } from './dialogs/SortModal.js';
import { LibraryModal } from './dialogs/LibraryModal.js';
import { LibraryFilters } from './dialogs/LibraryFilters.js';
import { FilterItems } from './dialogs/FilterItems.js';
import { FilterModal } from './dialogs/FilterModal.js';

class LibraryPage extends Page {
    constructor() {
        super();
        this._initializeLibraryState();

        // Bindings
        this._onTabClick = this._handleTabClick.bind(this);
        this._onAlphaClick = this._handleAlphaClick.bind(this);
        this._onPageChange = this._handlePageChange.bind(this);
        this._onGridClick = this._handleGridClick.bind(this);

        // Alphabet quick-jump sequence token and offset cache (Unlimited Scroll Mode)
        this._scrollLetterSeq = 0;
        this._letterOffsetCache = new Map();

        // Mark as async page for Navigation State
        // (Page.init won't restore scroll/focus until we call restoreScrollFocusWhenReady)
        this._isAsyncPage = true;

        // Restoration guard flag: suppresses reactive grid eviction and scroll calculations
        // while the saved focus position and DOM window boundaries are settling
        this._isRestoringFocus = false;

        // Lifecycle destruction tracking flag
        this._isDestroyed = false;

        // Progressive image chunk loading state for low-limit grids (< 60 items)
        this._idleChunkId = null;
        this._idleChunkType = null;

        // Debounce timer and navigation timestamp for decoupled image pre-warming
        this._preWarmTimer = null;
        this._lastGridNavTime = 0;

        // In-memory set of pre-warmed image URLs to prevent duplicate in-flight network requests
        this._preWarmedUrls = new Set();
    }

    async onInit() {
        this._startLibrarySession();
        const isVirtualLibrary = this.state.libraryId === 'all';
        const isSeerrLibrary = this.state.libraryId === 'seerr';
        this._readLibraryRoute(isSeerrLibrary);

        if (isSeerrLibrary) {
            this._setSeerrLibraryInfo();
        } else if (!isVirtualLibrary) {
            await this._fetchLibraryInfo();
        } else {
            this._setVirtualLibraryInfo();
        }

        const cacheKey = this._getCacheKey();
        const savedState = this._getSavedLibraryState(cacheKey);
        if (savedState) {
            this._restoreLibraryState(savedState, cacheKey);
            return;
        }

        this._prepareFreshLibrary();
        await Promise.all([this._resolveLibraryTitle(), this._loadItems()]);
        this._finishLibraryStartup();
    }

    /**
     * Handle back navigation
     * @returns {boolean} True if handled
     */
    onBack() {
        // Check if modal is open
        const overlay = this.$('#modal-overlay');
        if (overlay && overlay.classList.contains('visible')) {
            if (overlay.querySelector('.filter-modal')) {
                this._closeFilterModal();
            } else {
                this._closeModal();
            }
            return true;
        }
        return false;
    }

    /**
     * After a resume the poster grid loads its own rows again, as while it was shown,
     * instead of an IntersectionObserver on every pooled image (recomputed on every
     * frame of a glide). Views without the poster grid use the lazy loader.
     */
    reobserveImages() {
        const grid = this.$('#library-grid');
        const columns = this.state._gridColumns;
        const items = this.state.items;
        if (!grid || !grid.querySelector('.virtual-grid-row') || !columns || !items || !items.length) {
            super.reobserveImages();
            return;
        }
        // On webOS the restored focus can be on pagination/sidebar, and even a
        // focused card need not describe the whole visible viewport. Wait until
        // scroll restoration and foreground layout have settled.
        if (platformInfo.isWebOS) {
            this._schedulePosterResume();
            return;
        }
        const focused = this._resumeFocus && grid.contains(this._resumeFocus) ? this._resumeFocus : null;
        const rowEl = focused && focused.closest('.virtual-grid-row');
        const currentRow = rowEl ? parseInt(rowEl.dataset.rowIndex, 10) || 0 : 0;
        this._loadVisibleGridRows(grid, currentRow, Math.ceil(items.length / columns));
    }

    destroy() {
        super.destroy();
        this._disposeLibraryBindings();
    }

    onDestroyed() {
        this._isDestroyed = true;
        this._cancelPosterResume();
        this._stopWatchingWhileHidden();
        this._disposeLibraryWork();
        super.onDestroyed?.();
    }
}

composePage(
    LibraryPage,
    LibrarySession,
    LibraryRoute,
    LibraryStartup,
    LibraryCleanup,
    LibraryView,
    LibraryEvents,
    LibraryTabs,
    LibraryActions,
    LibraryHeader,
    LibraryLoadLayout,

    LibraryInfo,
    LibraryPreferences,
    InfiniteLoading,
    SeerrLibrary,
    LibraryQuery,
    CollectionItems,
    LibraryLoading,

    LibraryRows,
    LibraryVirtualRow,
    GenreGrid,
    GenreRows,
    UpcomingRows,
    MusicSuggestions,
    VideoSuggestions,

    LibraryColumns,
    PosterPrefetch,
    LibraryGrid,
    EmptyGrid,
    GridRows,
    GridNavigation,
    GridCards,
    GridWindow,
    GridRecycling,
    GridPosters,

    LibraryRestore,
    LibraryNavigation,
    LibraryKeepAlive,
    LibraryPagination,
    AlphaPicker,
    LetterJump,

    ViewModeModal,
    SortModal,
    LibraryModal,
    LibraryFilters,
    FilterItems,
    FilterModal
);

export default LibraryPage;
