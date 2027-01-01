import { imageCache } from '../../utils/ImageCache.js';
import { eventBus } from '../../core/EventBus.js';

export const LibraryCleanup = {
    _disposeLibraryBindings() {
        // ANDROID PORTRAIT: viewport rotation handler
        if (this._boundViewportColumnsChanged) {
            window.removeEventListener('resize', this._boundViewportColumnsChanged);
            this._boundViewportColumnsChanged = null;
        }
        if (this._resizeRelayoutTimer) {
            clearTimeout(this._resizeRelayoutTimer);
            this._resizeRelayoutTimer = null;
        }
        // Clear focus restoration safety fallback timer (upstream)
        if (this._focusRestoreSafetyTimeout) {
            clearTimeout(this._focusRestoreSafetyTimeout);
            this._focusRestoreSafetyTimeout = null;
        }

        // Cancel any pending progressive image idle chunk queue
        this._cancelIdleChunkQueue();

        // Clean up alphabet selector position listener
        if (this._onAlphaPickerPositionChanged) {
            eventBus.off('alphaPickerPosition:changed', this._onAlphaPickerPositionChanged);
            this._onAlphaPickerPositionChanged = null;
        }
        if (this._onLibraryPageSizeChanged) {
            eventBus.off('pref:libraryPageSize', this._onLibraryPageSizeChanged);
            eventBus.off('pref:libraryPageSize:changed', this._onLibraryPageSizeChanged);
            this._onLibraryPageSizeChanged = null;
        }

        if (this._onAlphaPickerScrollModeChanged) {
            eventBus.off('pref:alphaPickerScrollMode:changed', this._onAlphaPickerScrollModeChanged);
            this._onAlphaPickerScrollModeChanged = null;
        }

        // Clean up global default library view mode and column change listeners
        if (this._onDefaultLibraryViewModeChanged) {
            eventBus.off('pref:defaultLibraryViewMode:changed', this._onDefaultLibraryViewModeChanged);
            eventBus.off('pref:defaultLibraryGridColumns:changed', this._onDefaultLibraryViewModeChanged);
            this._onDefaultLibraryViewModeChanged = null;
        }

        // Clean up background and sleep listeners
        if (this._onAppHidden) {
            eventBus.off('app:hidden', this._onAppHidden);
            this._onAppHidden = null;
        }
        if (this._onAppVisible) {
            eventBus.off('app:visible', this._onAppVisible);
            this._onAppVisible = null;
        }

        this.$('#library-tabs')?.removeEventListener('click', this._onTabClick);
        this.$('#alpha-picker')?.removeEventListener('click', this._onAlphaClick);

        this._cancelFastScroll();
        if (this._cancelDeferredRowLoad) {
            this._cancelDeferredRowLoad();
            this._cancelDeferredRowLoad = null;
        }
        this._deferredRowLoad = null;

        // Clean up the merged grid evaluation listeners
        if (this._onGridFocusChanged) {
            eventBus.off('focus:changed', this._onGridFocusChanged);
            this._onGridFocusChanged = null;
        }
        if (this._onGridScroll) {
            const scrollContainer = this.$('#library-scroll-container') || this.el?.querySelector('.page-content');
            scrollContainer?.removeEventListener('scroll', this._onGridScroll);
            scrollContainer?.removeEventListener('wheel', this._onGridWheel);
            scrollContainer?.removeEventListener('touchmove', this._onGridTouch);
            window.removeEventListener('scroll', this._onGridScroll);
            this._onGridScroll = null;
            this._onGridWheel = null;
            this._onGridTouch = null;
        }
        if (this._gridEvalFrameId) {
            cancelAnimationFrame(this._gridEvalFrameId);
            this._gridEvalFrameId = null;
        }
        if (this._cancelDeferredGridSync) {
            this._cancelDeferredGridSync();
            this._cancelDeferredGridSync = null;
            this._deferredGridSync = null;
        }
        if (this._cancelLoadAllPosters) {
            this._cancelLoadAllPosters();
            this._cancelLoadAllPosters = null;
        }

        // Cancel background idle prefetch timer so pending fetches do not fire after page unmount
        if (this._libraryIdlePrefetchTimer) {
            clearTimeout(this._libraryIdlePrefetchTimer);
            this._libraryIdlePrefetchTimer = null;
        }

        // Cancel scheduled progressive row hydration frame
        if (this._progressiveHydrationFrameId) {
            cancelAnimationFrame(this._progressiveHydrationFrameId);
            this._progressiveHydrationFrameId = null;
        }

        this._gridEvalPending = false;
        this._gridFocusElement = null;
        this._gridScrollTop = null;
        this._pendingFocusEval = false;
        this._pendingScrollEval = false;
        this._isRestoringFocus = false;
    },

    _disposeLibraryWork() {
        // Cancel any pending progressive image idle chunk queue
        this._cancelIdleChunkQueue();

        // Cancel any pending scheduled pre-warm timers
        if (this._preWarmTimer) {
            clearTimeout(this._preWarmTimer);
            this._preWarmTimer = null;
        }

        // Cancel pending background prefetch timeouts
        if (this._libraryIdlePrefetchTimer) {
            clearTimeout(this._libraryIdlePrefetchTimer);
            this._libraryIdlePrefetchTimer = null;
        }

        // Cancel progressive hydration animation frame
        if (this._progressiveHydrationFrameId) {
            cancelAnimationFrame(this._progressiveHydrationFrameId);
            this._progressiveHydrationFrameId = null;
        }

        // Immediately abort any in-flight speculative preloads so connection pool is freed
        if (imageCache && typeof imageCache.cancel === 'function') {
            imageCache.cancel();
        }

        // Clear pre-warmed URL registry
        if (this._preWarmedUrls) {
            this._preWarmedUrls.clear();
            this._preWarmedUrls = null;
        }

        // Unsubscribe from series marker load events
        if (this._markerUnsub) {
            this._markerUnsub();
            this._markerUnsub = null;
        }
    }
};
