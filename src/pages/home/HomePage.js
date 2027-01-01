// Page-scoped styles - loads with this module's chunk instead of the boot bundle
import '../../styles/home.css';
import '../../styles/hero-carousel.css';

import { composePage } from '../details/shared/ComposePage.js';
import { HomeKeepAlive } from './HomeKeepAlive.js';
import { RowRefresh } from './RowRefresh.js';
import { HomeCleanup } from './HomeCleanup.js';
import { ServerReadiness } from './ServerReadiness.js';
import { HomeLoading } from './HomeLoading.js';
import { RowDescriptors } from './RowDescriptors.js';
import { RecommendationRows } from './RecommendationRows.js';
import { RowPrefetch } from './RowPrefetch.js';
import { RenderPipeline } from './RenderPipeline.js';
import { SkeletonRows } from './SkeletonRows.js';
import { RowLoading } from './RowLoading.js';
import { DeferredRows } from './DeferredRows.js';
import { DeferredScheduling } from './DeferredScheduling.js';
import { HomeRow } from './HomeRow.js';
import { HomeFocus } from './HomeFocus.js';
import { HomeActions } from './HomeActions.js';
import { RowNavigation } from './RowNavigation.js';
import { HeroLoading } from './HeroLoading.js';
import { HomeScreenSections } from './HomeScreenSections.js';
import { RowSizing } from './RowSizing.js';
import { RowImages } from './RowImages.js';
import { LibraryThumbnails } from './LibraryThumbnails.js';
import { HomeCache } from './HomeCache.js';
import { HomeHero } from './HomeHero.js';
import { RowPartition } from './RowPartition.js';
import { PlaybackState } from './PlaybackState.js';
import Page from '../Page.js';
import { api } from '../../api/index.js';
import { router } from '../../core/Router.js';
import { eventBus } from '../../core/EventBus.js';
import { focusManager } from '../../ui/FocusManager.js';
import { log } from './HomeConfig.js';

class HomePage extends Page {
    constructor() {
        super();
        this.title = 'Home';
        this._isMounted = false;
        this._virtualRows = [];
        this._rowRegistry = new Map();
        this._hssSections = [];
        this._hssProvider = null;
        this._renderedRowCount = 0;
        this._focusInitialized = false;
        this._splashHidden = false;
        this._libraries = [];
        this._hero = null;
        this._deferredDescriptors = [];
        this._nextDeferredDescIndex = 0;
        this._isDeferredLoading = false;
        this._autoFocusOnLoad = false;
        this._networkPrefetchTimer = null;
        this._networkPrefetchStaggerTimers = [];
        this._eagerCacheTimer = null;
        this._pendingScrollFinishedBatch = false;
        this._homeSentinelObserver = null;
        this._homeIdlePrefetchTask = null;
        this._homeIdlePrefetchTimer = null;
        this._deferredCacheTask = null;
        this._rowPrewarmTasks = [];
        this._lastDeferredBatchAt = 0;
        this._pendingFocusRestore = null;

        // Serializes row DOM builds across macrotask ticks when batch-mounting
        // pre-fetched or cached rows so multiple VirtualCardRow mounts never clump.
        this._rowRenderQueue = Promise.resolve();
        this._rowRenderGateActive = false;
        this._hasRenderedRowInTurn = false;

        // Mark as async page for Navigation State so scroll/focus restoration is deferred
        this._isAsyncPage = true;
        this._waitingForServerReady = false;
        this._serverReadyPollInterval = null;
        this._isProbingServerReady = false;
        this._onTrapPopped = () => {
            if (!this._isMounted || this._suspended) return;

            // First priority: run deferred focus restoration if it was blocked during page load
            if (typeof this._pendingFocusRestore === 'function') {
                log.info('Focus trap popped - executing deferred homepage focus restoration');
                this._pendingFocusRestore();
                this._pendingFocusRestore = null;
            } else {
                // Safety net: check if focus was stranded or lost when the modal was popped
                const currentFocused = focusManager.getFocused();
                if (!currentFocused || !document.contains(currentFocused)) {
                    log.warn('Focus lost after modal dismissal, executing homepage focus fallback');
                    this._restoreHomepageFocusFallback();
                }
            }
        };
        eventBus.on('focus:trapPopped', this._onTrapPopped);
    }

    render() {
        return `
            <div class="page home-page">
                <main class="page-content" id="home-content">
                    <div class="page-error" style="display: none;"></div>
                    <div id="home-hero-placeholder"></div>
                    <div class="home-rows" id="home-rows">
                        <!-- Rows are progressively injected here by _loadAndRenderRow() -->

                        <!-- Sentinel element watched by IntersectionObserver.
                             Moved below each batch of newly inserted skeleton rows
                             so it always trails the last visible P2 batch. -->
                        <div class="home-rows-sentinel" id="home-rows-sentinel" style="height:20px;width:100%;"></div>
                    </div>
                </main>
            </div>
        `;
    }

    onInit() {
        this._isMounted = true;

        // Guard: must be authenticated to show home
        if (!api.isAuthenticated) {
            log.warn('Not authenticated, redirecting to login');
            router.navigate('/login', { replace: true });
            return;
        }

        // Attach delegated event listeners once on the stable container
        this._attachDelegatedListeners();

        // Kick off the progressive render pipeline
        this._startRenderPipeline();
    }

    onBack() {
        // Emit exit request to display the ExitDialog (or exit immediately if confirmation is disabled)
        eventBus.emit('app:exitRequested');

        // CRUCIAL: Return true to indicate to App.js that the back button was fully handled.
        // Returning undefined or false causes App.js to execute router.back(), which either pops
        // history incorrectly or emits a duplicate app:exitRequested event.
        return true;
    }
}

composePage(
    HomePage,
    HomeKeepAlive,
    RowRefresh,
    HomeCleanup,
    ServerReadiness,
    HomeLoading,
    RowDescriptors,
    RecommendationRows,
    RowPrefetch,
    RenderPipeline,
    SkeletonRows,
    RowLoading,
    DeferredRows,
    DeferredScheduling,
    HomeRow,
    HomeFocus,
    HomeActions,
    RowNavigation,
    HeroLoading,
    HomeScreenSections,
    RowSizing,
    RowImages,
    LibraryThumbnails,
    HomeCache,
    HomeHero,
    RowPartition,
    PlaybackState
);

export default HomePage;
