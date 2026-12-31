/**
 * ============================================================================
 * Litefin Tizen - Home Page (v2 Rewrite)
 * ============================================================================
 *
 * Architecture: Row Descriptor System
 * ------------------------------------
 * Each visual row is described by a lightweight RowDescriptor object.
 * This completely decouples data fetching from rendering, enabling:
 *   - Progressive rendering: rows appear as data arrives, not all-at-once.
 *   - Skeleton-first UX: placeholder shimmer rows appear instantly on load.
 *   - Phase 2 extensibility: row order/visibility comes from a single
 *     `_getRowDescriptors()` method — settings just mutates this array.
 *
 * Why the rewrite?
 * -----------------
 * The v1 code had a render-blocking waterfall:
 *   1. Fetch ALL data (resume + nextUp + all library latest) first.
 *   2. Then render ALL rows in one giant synchronous DOM mutation.
 *   3. Then register ALL focus sections.
 *
 * On Tizen's slow CPU, bunching that many DOM writes + focus registrations
 * into a single frame caused a multi-frame compositor blockage. Users
 * perceived this as the page being "frozen" during initial load.
 *
 * The fix: rows render independently, one by one, as their data arrives.
 * ============================================================================
 */

// Page-scoped styles - loads with this module's chunk instead of the boot bundle
import '../styles/home.css';
import '../styles/hero-carousel.css';

import Page from './Page.js';
import { api, auth } from '../api/index.js';
import { VirtualCardRow } from '../components/VirtualCardRow.js';
import { state } from '../core/StateManager.js';
import { router } from '../core/Router.js';
import { eventBus } from '../core/EventBus.js';
import { focusManager } from '../ui/FocusManager.js';
import { layoutManager } from '../ui/LayoutManager.js';
import { scrollController } from '../ui/ScrollController.js';
import { idleGate } from '../utils/IdleGate.js';
import { markPerfOperation } from '../utils/PerfMarker.js';
import { lazyLoader } from '../utils/LazyLoader.js';
import { storage } from '../utils/StorageService.js';
import { logger } from '../utils/Logger.js';
import { i18n } from '../utils/i18n.js';
import { platformInfo } from '../utils/PlatformInfo.js';
import { imageCache } from '../utils/ImageCache.js';
import { imageService } from '../utils/ImageService.js';
import CardRenderer from '../utils/CardRenderer.js';
import { quickPlayItem } from '../utils/QuickPlay.js';
import { homeLayoutManager } from '../utils/HomeLayoutManager.js';
import { pluginManager } from '../plugins/PluginManager.js';
import HeroCarousel from '../ui/HeroCarousel.js';
import { getSeriesLastWatchedDates } from '../utils/NextUpActivity.js';
import { fireHomeRowPrefetch, consumeHomeRowPrefetch, shouldMergeResumeNextUp } from '../utils/HomeRowPrefetch.js';
import { PlayerSettings } from '../utils/PlayerSettings.js';
// -----------------------------------------------------------------------------
// Recommendation Engine & Taste Profiling (Because You Watched / Similar)
// -----------------------------------------------------------------------------
import {
    createBecauseWatchedLoader,
    createSerialQueue,
    isRecommendationRowId,
    BYW_ROW_ID_PREFIX,
    clampRowCount,
    RECO_ROW_ID_PREFIX
} from '../utils/BecauseYouWatched.js';
import {
    createTasteProfileProvider,
    createTasteRowLoader,
    TASTE_KINDS,
    TASTE_PREF_KEYS,
    TASTE_HEADER_KEYS,
    TASTE_TITLE_KEYS
} from '../utils/TasteRecommendations.js';

// -----------------------------------------------------------------------------
// Home Screen Sections Server Plugin Integration
// -----------------------------------------------------------------------------
import { saveSectionList, isHomeScreenSectionsEnabled } from '../utils/HomeScreenSections.js';
import { createAppHomeScreenSectionsProvider, isSeerrAvailable } from '../utils/HomeScreenSectionsRuntime.js';
import { isHssPseudoId, isHssRowId } from '../utils/HomeScreenSectionsMapper.js';

const log = logger.create('HomePage');

// ============================================================================
// Constants
// ============================================================================

/**
 * Maximum number of images to preload per row.
 * Keeps memory usage bounded to roughly one screen-worth.
 */
const IMAGE_PREWARM_PER_ROW = 10;

/**
 * How long (in ms) to cache homepage data for instant back-navigation.
 * 24 hours — cache lives in-memory (StateManager) so it's automatically
 * cleared on app restart/refresh. Explicitly cleared on metadata refresh
 * calls and settings changes that affect homepage display.
 */
const PAGE_CACHE_TTL = 24 * 60 * 60 * 1000;

/**
 * Whether two row item lists would render the same cards (ids, order, user data,
 * and displayed metadata/image tags).
 * @param {Array} a
 * @param {Array} b
 * @returns {boolean}
 */
function sameRowItems(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i] || {};
        const y = b[i] || {};
        if (x.Id !== y.Id) return false;
        // Compare visible metadata & primary/backdrop artwork tags so refreshes
        // and image replacements are never skipped as "unchanged".
        if (x.Name !== y.Name || x.ProductionYear !== y.ProductionYear) return false;
        const ix = x.ImageTags || {};
        const iy = y.ImageTags || {};
        if (ix.Primary !== iy.Primary || ix.Thumb !== iy.Thumb) return false;
        const bx = x.BackdropImageTags && x.BackdropImageTags[0];
        const by = y.BackdropImageTags && y.BackdropImageTags[0];
        if (bx !== by || x.ParentThumbImageTag !== y.ParentThumbImageTag || x.ParentPrimaryImageTag !== y.ParentPrimaryImageTag) {
            return false;
        }
        const ux = x.UserData || {};
        const uy = y.UserData || {};
        if (
            ux.PlaybackPositionTicks !== uy.PlaybackPositionTicks ||
            ux.Played !== uy.Played ||
            ux.IsFavorite !== uy.IsFavorite ||
            ux.UnplayedItemCount !== uy.UnplayedItemCount
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Number of initial rows to load eagerly on first render before deferring the rest
 * to scroll/idle. Sliced directly from descriptors in the user's custom layout order.
 * 3 rows covers the immediately visible viewport on a 1080p/4K TV without over-fetching.
 */
const EAGER_ROW_COUNT = 6;

/**
 * Maximum total rows to mount eagerly when additional rows have pre-fetched
 * or cached items in memory (e.g. /Litefin/Items/Latest rows), preventing
 * post-splash scroll hitches while keeping huge multi-library instances bounded.
 */
const EAGER_PREFETCH_CAP = 10;

/**
 * Number of deferred rows to fetch per lazy-load batch.
 *
 * DEFERRED_BATCH_SIZE (2) applies to explicit user requests (D-pad boundary trigger)
 * so pressing Down mounts a comfortable buffer of rows instead of hitting a dead stop
 * on every single row. DEFERRED_BATCH_SIZE_BACKGROUND (2) applies to background prefetch.
 */
const DEFERRED_BATCH_SIZE = 2;
const DEFERRED_BATCH_SIZE_BACKGROUND = 2;

/**
 * Minimum real-time gap (ms) between two deferred batch renders.
 * Spaced by 150ms to yield to the compositor between DOM mount operations.
 */
const DEFERRED_BATCH_MIN_SPACING_MS = 150;

/**
 * Card width definitions (matching home.css) — used by VirtualCardRow internally.
 * Landscape: 400px, Portrait: 240px, gap: 24px.
 * Kept here for reference; VirtualCardRow reads these from its own constructor options.
 */

// ============================================================================
// Row Descriptor Schema (for documentation / IDE autocomplete)
// ============================================================================

/**
 * @typedef {Object} RowDescriptor
 * @property {string}   id          - Stable unique ID (used for focus sections + Phase 2 settings)
 * @property {string}   title       - Localized display title for the section header
 * @property {number}   priority    - Render order. Lower = renders first. Tied priorities render in parallel.
 * @property {Function} fetchFn     - async () => Array of Jellyfin items (or null if empty/skipped)
 * @property {'landscape'|'portrait'|'square'} layout - Card layout mode
 * @property {string}   [cardType]  - Passed to CardRenderer ('poster', 'square', etc.)
 * @property {string}   [contextType] - Spoiler/display context passed to CardRenderer
 */

class HomePage extends Page {
    constructor() {
        super();
        this.title = 'Home';

        /**
         * Tracks whether the page is still mounted.
         * All async callbacks guard against stale updates after navigation.
         * @type {boolean}
         */
        this._isMounted = false;

        /**
         * Ordered list of VirtualCardRow instances, indexed by render order.
         * Used for focus restoration and scroll pre-warming.
         * @type {VirtualCardRow[]}
         */
        this._virtualRows = [];

        /**
         * Mapping: rowId -> { descriptor, sectionEl, virtualRow }
         * Allows us to find a row by its stable ID for focus/state operations.
         * @type {Map<string, Object>}
         */
        this._rowRegistry = new Map();

        /**
         * Rows configured in the Home Screen Sections server plugin, loaded once
         * per pipeline run (or restored from the page cache).
         * @type {Array<Object>}
         */
        this._hssSections = [];

        /** @type {Object|null} Lazily created Home Screen Sections provider */
        this._hssProvider = null;

        /**
         * Count of rows that have been fully rendered (data loaded + DOM updated).
         * Used to detect when the first row is ready to receive focus.
         * @type {number}
         */
        this._renderedRowCount = 0;

        /**
         * Whether the initial focus has been set for this page load.
         * @type {boolean}
         */
        this._focusInitialized = false;

        /**
         * Whether the app:hideSplash event has already been emitted.
         * Used to ensure we only reveal the screen once focus is on the
         * correct row, not as soon as the skeleton rows are painted.
         * @type {boolean}
         */
        this._splashHidden = false;

        /**
         * Holds fetched libraries — shared across multiple descriptor fetchFns.
         * @type {Array}
         */
        this._libraries = [];

        /**
         * Hero Carousel instance
         * @type {HeroCarousel}
         */
        this._hero = null;

        /**
         * Flat ordered array of deferred RowDescriptors waiting to be loaded on demand.
         * Populated in _startRenderPipeline() in exact user-configured layout sequence.
         * @type {RowDescriptor[]}
         */
        this._deferredDescriptors = [];

        /**
         * Index into _deferredDescriptors of the next descriptor to load.
         * Incremented each time _loadNextDeferredBatch() consumes a batch.
         * @type {number}
         */
        this._nextDeferredDescIndex = 0;

        /**
         * Mutex: true while a deferred batch is in-flight.
         * Prevents the sentinel observer and D-pad hook from firing overlapping fetches.
         * @type {boolean}
         */
        this._isDeferredLoading = false;

        /**
         * Flag set when user presses Down at the bottom boundary.
         * Ensures that even if a deferred batch was already in-flight, focus
         * smoothly transfers into the first newly rendered row as soon as it mounts.
         * @type {boolean}
         */
        this._autoFocusOnLoad = false;

        /**
         * Timer handle for scheduling asynchronous background network prefetching
         * of subsequent deferred row items ahead of time.
         * @type {number|null}
         */
        this._networkPrefetchTimer = null;

        /**
         * Individual stagger timer handles for in-flight background network fetches.
         * @type {number[]}
         */
        this._networkPrefetchStaggerTimers = [];

        /**
         * Timer handle for prompt cache serialization on small eager-only home layouts.
         * @type {number|null}
         */
        this._eagerCacheTimer = null;

        /**
         * Guard ensuring only one single-shot scroll:finished listener is active.
         * @type {boolean}
         */
        this._pendingScrollFinishedBatch = false;

        /**
         * IntersectionObserver watching the #home-rows-sentinel element.
         * Fires _loadNextDeferredBatch() as the user scrolls near the bottom.
         * @type {IntersectionObserver|null}
         */
        this._homeSentinelObserver = null;

        /**
         * idleGate task id for deferred row prefetching.
         * Cleared on destroy to prevent execution on an unmounted page.
         * @type {number|null}
         */
        this._homeIdlePrefetchTask = null;

        /**
         * Fallback timer handle for the post-initial idle prefetch.
         * Cleared on destroy to prevent callbacks on a dead page instance.
         * @type {number|null}
         */
        this._homeIdlePrefetchTimer = null;

        /**
         * idleGate task id for the deferred-batch cache refresh (scroll prewarm
         * + page cache serialization). Deduplicated: only one task is ever queued.
         * @type {number|null}
         */
        this._deferredCacheTask = null;

        /**
         * idleGate task ids for per-row post-mount ImageCache pre-warming.
         * Cancelled on destroy so unmounted navigation clears queued tasks.
         * @type {number[]}
         */
        this._rowPrewarmTasks = [];

        /**
         * Timestamp of the last completed deferred batch render.
         * Used to enforce a minimum real-time gap between background batches.
         * @type {number}
         */
        this._lastDeferredBatchAt = 0;

        /**
         * Callback stored by _tryInitializeFocus() when a target row renders.
         * Step 7's rAF calls this after ALL rows are done to restore focus and
         * then hide the loading overlay. This ensures the page layout is stable
         * before scroll calculations and before the spinner disappears.
         * @type {Function|null}
         */
        this._pendingFocusRestore = null;

        // Serializes row DOM builds across macrotask ticks when batch-mounting
        // pre-fetched or cached rows so multiple VirtualCardRow mounts never clump.
        this._rowRenderQueue = Promise.resolve();
        this._rowRenderGateActive = false;
        this._hasRenderedRowInTurn = false;

        // Mark as async page for Navigation State so scroll/focus restoration is deferred
        this._isAsyncPage = true;

        /**
         * Tracks whether the home pipeline is waiting for a booting server (HTTP 503)
         * to finish initializing before reloading the home screen.
         * @type {boolean}
         */
        this._waitingForServerReady = false;

        /**
         * Interval handle for the 5-second server readiness probe loop.
         * @type {number|null}
         */
        this._serverReadyPollInterval = null;

        /**
         * Re-entrancy guard preventing overlapping server-ready probes if a
         * check takes longer than the 5-second interval.
         * @type {boolean}
         */
        this._isProbingServerReady = false;

        /**
         * Listen for modal focus trap dismissals (e.g. ExitDialog closed).
         * If homepage focus restoration was deferred because ExitDialog was visible,
         * run the deferred restoration once the modal is dismissed.
         * @type {Function|null}
         */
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

    /**
     * Home stays alive behind sub-pages (details, library, ...) so Back is instant.
     * Follows the Home cache preference: with caching off, Back rebuilds fresh.
     * @returns {boolean}
     */
    canKeepAlive(destPath = '') {
        if (!this._isMounted || storage.getItem('pref:homeScreenCache') === 'false') return false;
        if (destPath.indexOf('/player') === 0) {
            // Through playback only where a hidden page costs nothing to keep
            // (content-visibility: no style, layout, paint or layers while hidden)
            // and never in Low VRAM mode.
            const cheapToHide =
                typeof CSS !== 'undefined' &&
                typeof CSS.supports === 'function' &&
                CSS.supports('content-visibility', 'hidden');
            return cheapToHide && document.documentElement.getAttribute('data-low-vram') !== 'true';
        }
        return true;
    }

    /**
     * True when a kept-alive Home is still fresh enough to show again
     * (same rule as the page cache it replaces).
     * @returns {boolean}
     */
    isKeepAliveFresh() {
        return !!this._suspendedAt && Date.now() - this._suspendedAt < PAGE_CACHE_TTL;
    }

    onSuspend() {
        this._actionDialog?.destroy();
        // Free HTTP slots for the next page, like onDestroyed does, and start no
        // background work while hidden (playback needs the network and the CPU)
        imageCache.cancel();
        if (this._hero) this._hero._stopAutoScroll();
        this._cancelBackgroundWork();
        if (this._rowRegistry && this._rowRegistry.size > 0) {
            try {
                this._cacheHomeState();
            } catch (err) {
                log.warn('Failed to cache home state on suspend:', err);
            }
        }

        // Other pages mark Home out of date by deleting or replacing its page cache
        // (playback stop, played/favourite changes in Details, library scans). Watch
        // for both broad invalidations and fine-grained item events while hidden.
        this._staleWhileHidden = !state.get('home:pageCache');
        this._cacheChangedWhileHidden = false;
        this._fullRefreshOnResume = false;
        this._pendingUserDataChanges = new Map();
        this._pendingMetadataIds = new Set();
        this._pendingMetadataAll = false;
        this._pendingImagesChanged = false;

        this._onHiddenCacheChange = () => {
            this._cacheChangedWhileHidden = true;
        };
        state.subscribe('home:pageCache', this._onHiddenCacheChange);

        this._onHiddenPlaybackStop = () => {
            this._fullRefreshOnResume = true;
        };
        eventBus.on('player:stopped', this._onHiddenPlaybackStop);

        // Option 1: collect played/favourite updates for instant in-place patching
        this._onHiddenUserDataChange = (payload) => {
            if (!payload || !payload.itemId) return;
            const existing = this._pendingUserDataChanges.get(payload.itemId);
            const mergedUserData = existing
                ? { ...existing.userData, ...(payload.userData || {}) }
                : { ...(payload.userData || {}) };
            this._pendingUserDataChanges.set(payload.itemId, {
                userData: mergedUserData,
                seriesId: payload.seriesId || existing?.seriesId || null,
                seasonId: payload.seasonId || existing?.seasonId || null,
                type: payload.type || existing?.type || null
            });
        };
        eventBus.on('item:userDataChanged', this._onHiddenUserDataChange);

        // Option 2: collect metadata/image refreshes for targeted row & hero reloads
        this._onHiddenMetadataChange = (payload) => {
            if (!payload) return;
            if (payload.scope === 'all') {
                this._pendingMetadataAll = true;
            } else {
                if (payload.itemId) this._pendingMetadataIds.add(payload.itemId);
                if (payload.seriesId) this._pendingMetadataIds.add(payload.seriesId);
                if (payload.seasonId) this._pendingMetadataIds.add(payload.seasonId);
            }
            if (payload.imagesChanged) {
                this._pendingImagesChanged = true;
            }
        };
        eventBus.on('item:metadataChanged', this._onHiddenMetadataChange);
    }

    onResume() {
        this._stopWatchingWhileHidden();

        // If the server was still starting up (HTTP 503) when we navigated away,
        // resume the 5s readiness poll and probe immediately in case it is ready now.
        if (this._waitingForServerReady) {
            this._startServerReadyPolling();
            this._probeServerReadyOnce();
            return;
        }

        const hasUserDataChanges = this._pendingUserDataChanges && this._pendingUserDataChanges.size > 0;
        const hasMetadataChanges =
            this._pendingMetadataAll || (this._pendingMetadataIds && this._pendingMetadataIds.size > 0);
        const needFullRefresh = this._fullRefreshOnResume;
        const needFallbackRefresh = this._staleWhileHidden || this._cacheChangedWhileHidden;

        // Snapshot and reset pending buffers before kicking off any async work
        const userDataChanges = hasUserDataChanges ? new Map(this._pendingUserDataChanges) : null;
        const metadataIds = hasMetadataChanges ? new Set(this._pendingMetadataIds) : null;
        const metadataAll = this._pendingMetadataAll;
        const imagesChanged = this._pendingImagesChanged;

        this._staleWhileHidden = false;
        this._cacheChangedWhileHidden = false;
        this._fullRefreshOnResume = false;
        this._pendingUserDataChanges = new Map();
        this._pendingMetadataIds = new Set();
        this._pendingMetadataAll = false;
        this._pendingImagesChanged = false;

        if (needFullRefresh) {
            // Playback affects Resume, Next Up, unplayed counts, and order globally
            this._softRefreshRows().catch((err) => log.warn('Home refresh after return failed', err));
        } else if (userDataChanges || metadataIds || metadataAll) {
            // Targeted in-place patching (user data) + selective row/hero refetch (metadata/images)
            this._applyPendingItemChanges(userDataChanges, metadataIds, metadataAll, imagesChanged).catch((err) =>
                log.warn('Home targeted refresh after return failed', err)
            );
        } else if (needFallbackRefresh) {
            this._softRefreshRows().catch((err) => log.warn('Home refresh after return failed', err));
        }
    }

    /** @private */
    _stopWatchingWhileHidden() {
        if (this._onHiddenCacheChange) {
            state.unsubscribe('home:pageCache', this._onHiddenCacheChange);
            this._onHiddenCacheChange = null;
        }
        if (this._onHiddenPlaybackStop) {
            eventBus.off('player:stopped', this._onHiddenPlaybackStop);
            this._onHiddenPlaybackStop = null;
        }
        if (this._onHiddenUserDataChange) {
            eventBus.off('item:userDataChanged', this._onHiddenUserDataChange);
            this._onHiddenUserDataChange = null;
        }
        if (this._onHiddenMetadataChange) {
            eventBus.off('item:metadataChanged', this._onHiddenMetadataChange);
            this._onHiddenMetadataChange = null;
        }
    }

    // Serialize changes made from successive dialogs and on return from playback.
    // An earlier failed refresh must not prevent the next one from running.
    _queueRowRefresh(refresh) {
        const next = (this._rowRefresh || Promise.resolve()).then(() => {
            if (this._isMounted && !this._suspended) return refresh();
        });
        this._rowRefresh = next.catch(() => {});
        return next;
    }

    /**
     * Apply targeted item changes from the dialog or collected while Home was suspended:
     * - UserData updates patch card DOM badges in place with zero extra fetches
     *   for normal rows, and re-fetch only server-filtered rows (resume, next-up,
     *   latest when hidePlayedInLatest is active, or parent series rows).
     * - Metadata/image updates re-fetch only rows (and hero) containing the
     *   changed item IDs.
     * @private
     */
    async _applyPendingItemChanges(userDataChanges, metadataIds, metadataAll, imagesChanged) {
        return this._queueRowRefresh(async () => {
            const rowsToRefetch = new Set();
            const forceReplaceIds = new Set();
            let refreshHero = false;

            // Clear cached card HTML so virtual row window recycles render fresh badges/images
            CardRenderer.clearCache();

            // ── 1. UserData changes: patch cards in place, queue filtered rows ──
            if (userDataChanges && userDataChanges.size > 0) {
                let anyPlayedChanged = false;
                const changedSeriesIds = new Set();
                for (const change of userDataChanges.values()) {
                    if (change.userData && change.userData.Played !== undefined) {
                        anyPlayedChanged = true;
                        if (change.seriesId) changedSeriesIds.add(change.seriesId);
                    }
                }

                // Server-filtered rows depend on Played/PlaybackPositionTicks for membership
                if (this._rowRegistry.has('resume')) rowsToRefetch.add('resume');
                if (this._rowRegistry.has('next-up')) rowsToRefetch.add('next-up');

                const hidePlayedInLatest = this._shouldHidePlayedInLatest();
                for (const [id, entry] of this._rowRegistry) {
                    const items = entry.virtualRow && entry.virtualRow.items;
                    if (!items || !items.length) continue;

                    // Re-fetch Latest rows only when hiding played items and played state changed
                    if (hidePlayedInLatest && anyPlayedChanged && id.startsWith('latest-')) {
                        rowsToRefetch.add(id);
                    }

                    for (let i = 0; i < items.length; i++) {
                        const item = items[i];
                        if (!item) continue;

                        // Direct match: patch item UserData and its live DOM card in place
                        const change = userDataChanges.get(item.Id);
                        if (change) {
                            item.UserData = { ...(item.UserData || {}), ...change.userData };
                            const cards = entry.sectionEl
                                ? entry.sectionEl.querySelectorAll(`.media-card[data-item-id="${item.Id}"]`)
                                : [];
                            for (let c = 0; c < cards.length; c++) {
                                CardRenderer.patchCardUserData(cards[c], item);
                            }
                        }

                        // Episode played change affects its parent Series card's unplayed badge count
                        if (changedSeriesIds.has(item.Id)) {
                            rowsToRefetch.add(id);
                        }
                    }
                }
            }

            // ── 2. Metadata / image changes: queue only matching rows & hero ────
            if (metadataAll) {
                for (const id of this._rowRegistry.keys()) {
                    rowsToRefetch.add(id);
                    forceReplaceIds.add(id);
                }
                refreshHero = true;
            } else if (metadataIds && metadataIds.size > 0) {
                for (const [id, entry] of this._rowRegistry) {
                    const items = entry.virtualRow && entry.virtualRow.items;
                    if (!items || !items.length) continue;
                    const hasMatch = items.some(
                        (item) =>
                            item &&
                            (metadataIds.has(item.Id) ||
                                (item.SeriesId && metadataIds.has(item.SeriesId)) ||
                                (item.SeasonId && metadataIds.has(item.SeasonId)))
                    );
                    if (hasMatch) {
                        rowsToRefetch.add(id);
                        // Force replace on explicit metadata/image refreshes so even
                        // same-tag overwrites pick up the new cached image.
                        forceReplaceIds.add(id);
                    }
                }

                // Refresh hero carousel only if a changed item is currently featured in it
                if (this._hero && Array.isArray(this._hero._items)) {
                    refreshHero = this._hero._items.some(
                        (item) =>
                            item &&
                            (metadataIds.has(item.Id) ||
                                (item.SeriesId && metadataIds.has(item.SeriesId)))
                    );
                }
            }

            // ── 3. Re-fetch only the queued rows ────────────────────────────────
            if (rowsToRefetch.size > 0) {
                const descriptors = this._getRowDescriptors();
                const byId = new Map(descriptors.map((d) => [d.id, d]));
                for (const id of rowsToRefetch) {
                    const desc = byId.get(id);
                    const entry = this._rowRegistry.get(id);
                    if (!desc || !entry) continue;
                    let items;
                    try {
                        items = await desc.fetchFn();
                    } catch (err) {
                        log.warn(`Targeted refresh of row "${id}" failed`, err);
                        continue;
                    }
                    if (!this._isMounted || this._suspended) return;
                    const current = this._rowRegistry.get(id);
                    if (!current) continue;
                    const nextItems = items || [];
                    if (!forceReplaceIds.has(id) && !imagesChanged && sameRowItems(current.virtualRow.items, nextItems)) {
                        continue;
                    }
                    this._replaceRow(desc, current, nextItems);
                }
            }

            // ── 4. Refresh hero carousel if its featured items were mutated ─────
            if (refreshHero && this._isMounted && !this._suspended) {
                try {
                    await this._loadHeroCarousel();
                } catch (err) {
                    log.warn('Targeted hero carousel refresh failed', err);
                }
            }

            this._savePageCache();
        });
    }

    /**
     * Re-fetch the rendered rows and re-render only the rows whose content changed
     * (items, order, progress, played/favourite state). Used when a kept Home comes
     * back after playback or after changes made elsewhere: the page appears at once
     * with its focus and scroll, and changed rows update in place a moment later.
     * @private
     */
    async _softRefreshRows() {
        return this._queueRowRefresh(async () => {
            const descriptors = this._getRowDescriptors();
            const byId = new Map(descriptors.map((d) => [d.id, d]));
            const rowIds = Array.from(this._rowRegistry.keys());
            for (const id of rowIds) {
                const desc = byId.get(id);
                const entry = this._rowRegistry.get(id);
                if (!desc || !entry) continue;
                let items;
                try {
                    items = await desc.fetchFn();
                } catch (err) {
                    log.warn(`Refresh of row "${id}" failed`, err);
                    continue;
                }
                if (!this._isMounted || this._suspended) return;
                const current = this._rowRegistry.get(id);
                if (!current || sameRowItems(current.virtualRow.items, items || [])) continue;
                this._replaceRow(desc, current, items || []);
            }
            this._savePageCache();
        });
    }

    /**
     * Swap a rendered row's content, keeping focus on the same item (or the nearest
     * card when that item left the row). An empty result removes the row.
     * @private
     */
    _replaceRow(desc, entry, items) {
        const sectionName = `home-row-${desc.id}`;
        const focused = focusManager.getFocused();
        const hadFocus = !!(focused && entry.sectionEl.contains(focused));
        const focusedId = hadFocus ? focused.dataset.itemId : null;
        const focusedIdx = hadFocus ? parseInt(focused.dataset.virtualIndex, 10) || 0 : -1;
        const container = this.$('#home-rows');

        this._rowRegistry.delete(desc.id);
        this._virtualRows = this._virtualRows.filter((v) => v !== entry.virtualRow);

        if (!items.length) {
            const prev = entry.sectionEl.previousElementSibling;
            const next = entry.sectionEl.nextElementSibling;
            focusManager.unregister(sectionName);
            entry.sectionEl.remove();
            for (const neighbour of [prev, next]) {
                if (neighbour && neighbour.dataset && neighbour.dataset.rowId && container) {
                    this._relinkAdjacentSections(container, neighbour, neighbour.dataset.rowId);
                }
            }
            if (hadFocus) {
                const target =
                    (next && next.dataset && next.dataset.rowId) || (prev && prev.dataset && prev.dataset.rowId);
                if (target) focusManager.setActiveSection(`home-row-${target}`, true);
            }
            return;
        }

        this._renderRow(desc, items);
        const fresh = this._rowRegistry.get(desc.id);
        if (hadFocus && fresh) {
            let idx = focusedId ? items.findIndex((it) => it && it.Id === focusedId) : -1;
            if (idx < 0) idx = Math.max(0, Math.min(focusedIdx, items.length - 1));
            const node = fresh.virtualRow.focusByIndex(idx);
            if (node) focusManager.focusElement(node, { instantScroll: true });
        }
    }

    /**
     * Cancel idle prefetch, image pre-warm, cache and network prefetch timers.
     * @private
     */
    _cancelBackgroundWork() {
        if (this._homeIdlePrefetchTask) {
            idleGate.cancel(this._homeIdlePrefetchTask);
            this._homeIdlePrefetchTask = null;
        }
        if (this._homeIdlePrefetchTimer) {
            clearTimeout(this._homeIdlePrefetchTimer);
            this._homeIdlePrefetchTimer = null;
        }
        if (this._eagerCacheTimer) {
            clearTimeout(this._eagerCacheTimer);
            this._eagerCacheTimer = null;
        }
        if (this._deferredCacheTask) {
            idleGate.cancel(this._deferredCacheTask);
            this._deferredCacheTask = null;
        }
        if (this._rowPrewarmTasks && this._rowPrewarmTasks.length > 0) {
            for (let i = 0; i < this._rowPrewarmTasks.length; i++) {
                idleGate.cancel(this._rowPrewarmTasks[i]);
            }
            this._rowPrewarmTasks = [];
        }
        if (this._networkPrefetchTimer) {
            clearTimeout(this._networkPrefetchTimer);
            this._networkPrefetchTimer = null;
        }
        if (this._networkPrefetchStaggerTimers && this._networkPrefetchStaggerTimers.length > 0) {
            for (let i = 0; i < this._networkPrefetchStaggerTimers.length; i++) {
                clearTimeout(this._networkPrefetchStaggerTimers[i]);
            }
            this._networkPrefetchStaggerTimers = [];
        }
        this._stopServerReadyPolling();
    }

    /**
     * Start polling the server every 5 seconds until it finishes starting up
     * (HTTP 503 -> 200 OK), then reload the home screen.
     * @private
     */
    _startServerReadyPolling() {
        // Ensure only one polling interval is active at a time
        this._stopServerReadyPolling();

        log.info('Starting 5s server readiness probe loop...');
        this._serverReadyPollInterval = setInterval(() => {
            this._probeServerReadyOnce();
        }, 5000);
    }

    /**
     * Stop the 5-second server readiness polling timer if active.
     * @private
     */
    _stopServerReadyPolling() {
        if (this._serverReadyPollInterval) {
            clearInterval(this._serverReadyPollInterval);
            this._serverReadyPollInterval = null;
        }
    }

    /**
     * Execute a single readiness probe against /System/Info/Public.
     * When the server responds OK, clears the error banner, notifies the
     * sidebar to reload libraries, and restarts the home render pipeline.
     * @private
     */
    async _probeServerReadyOnce() {
        // Skip if unmounted, suspended in background, or a previous probe is still in flight
        if (!this._isMounted || this._suspended || this._isProbingServerReady) {
            return;
        }

        this._isProbingServerReady = true;
        try {
            log.debug('Probing server readiness...');
            const isReady = await auth.checkServerStatus();

            // Bail out if the user navigated away while the probe was in flight
            if (!this._isMounted || this._suspended) {
                return;
            }

            if (isReady) {
                log.info('Server is ready! Reloading home screen...');
                this._waitingForServerReady = false;
                this._stopServerReadyPolling();
                this.hideError();

                // Notify other shell components (e.g. Sidebar) that the server is up
                eventBus.emit('server:ready');

                // Reset focus/row counters so the fresh pipeline initializes focus cleanly
                this._focusInitialized = false;
                this._renderedRowCount = 0;
                this._startRenderPipeline();
            }
        } catch (probeErr) {
            log.debug('Server readiness probe failed:', probeErr);
        } finally {
            this._isProbingServerReady = false;
        }
    }

    /**
     * Preserves homepage state immediately before component destruction
     * so navigating away (/home -> /library) guarantees cached state.
     */
    onBeforeDestroy() {
        // Ensure homepage state is preserved for instant back-navigation even
        // if user navigates away before the deferred idle cache task executes.
        // Save before child components and hero carousel are torn down.
        if (!this._wasPageCached && this._rowRegistry && this._rowRegistry.size > 0) {
            try {
                this._cacheHomeState();
            } catch (err) {
                log.warn('Failed to cache home state during onBeforeDestroy:', err);
            }
        }
    }

    onDestroyed() {
        this._actionDialog?.destroy();
        this._isMounted = false;
        // Disarm any pending row-render stagger gate left open during navigation
        this._rowRenderGateActive = false;
        this._hasRenderedRowInTurn = false;

        /*
         * CRITICAL: Cancel all pending background image preloads immediately.
         *
         * The home page queues dozens of `new Image()` preload requests. Each
         * one holds an HTTP connection slot. Chromium's per-host connection pool
         * is only 6 slots — if these preloads are still in-flight when the user
         * navigates to the next page, every API XHR/fetch call blocks for up to
         * 30s waiting for a free slot. cancel() sets img.src = '' on every
         * in-flight Image, which causes the browser to abort the TCP request
         * synchronously and return the slot to the pool.
         */
        imageCache.cancel();

        // Ensure homepage state is preserved for instant back-navigation even
        // if user navigates away before the deferred idle cache task executes.
        // Save before hero destruction so active hero items and metadata are captured.
        if (!this._wasPageCached && this._rowRegistry && this._rowRegistry.size > 0) {
            try {
                this._cacheHomeState();
            } catch (err) {
                log.warn('Failed to cache home state during onDestroyed:', err);
            }
        }

        if (this._hero) {
            this._hero.destroy();
            this._hero = null;
        }

        // Disconnect the scroll sentinel observer and clear any pending idle-prefetch timer
        if (this._homeSentinelObserver) {
            this._homeSentinelObserver.disconnect();
            this._homeSentinelObserver = null;
        }
        this._cancelBackgroundWork();
        this._stopWatchingWhileHidden();

        // Clean up modal trap popped listener
        if (this._onTrapPopped) {
            eventBus.off('focus:trapPopped', this._onTrapPopped);
            this._onTrapPopped = null;
        }

        this._pendingScrollFinishedBatch = false;
        this._autoFocusOnLoad = false;
        this._setSentinelLoading(false);
    }

    /**
     * Override Page.setLoading to suppress the premature app:hideSplash
     * that the base implementation emits when hiding the spinner.
     *
     * On the home page, the loading screen must stay visible until focus
     * has been placed on the correct row (handled in _tryInitializeFocus).
     * Revealing the UI before that causes a visible jump: the screen shows
     * with focus on row 1, then snaps to the restored row a frame later.
     *
     * The base setLoading(false) still removes the 'loading' CSS class so
     * the skeleton rows become interactive, but we swallow the hideSplash
     * event here and re-emit it ourselves at the end of _tryInitializeFocus.
     */
    setLoading(show) {
        if (!this.el) return;

        const isCurrentlyLoading = this.el.classList.contains('loading');

        if (show) {
            let loader = this.el.querySelector('.page-loading');
            if (!loader) {
                loader = document.createElement('div');
                loader.className = 'page-loading';
                loader.innerHTML = '<div class="loading-spinner"></div>';
                this.el.appendChild(loader);
            }
            if (!isCurrentlyLoading) {
                this.el.classList.add('loading');
            }
        } else if (isCurrentlyLoading) {
            // Remove loading class so the skeletons become interactive,
            // but do NOT emit app:hideSplash yet — that happens in
            // _tryInitializeFocus after the correct row is focused.
            this.el.classList.remove('loading');
        }
    }

    /**
     * Emit app:hideSplash exactly once.
     * Called either from _tryInitializeFocus (normal path, after focus is set)
     * or from error paths in the pipeline where no rows will ever render.
     */
    _hideSplash() {
        if (!this._splashHidden) {
            this._splashHidden = true;
            this.setLoading(false);
            eventBus.emit('app:hideSplash');
        }
    }

    // =========================================================================
    // Row Descriptor System
    // =========================================================================

    /**
     * Returns the ordered list of row descriptors for the home page.
     *
     * This is the SINGLE insertion point for Phase 2 settings.
     * Phase 2 will read user preferences and reorder/filter this array:
     *
     *   const savedOrder = storage.getItem('home:rowOrder');
     *   if (savedOrder) descriptors = applyUserOrder(descriptors, JSON.parse(savedOrder));
     *
     * Each descriptor is self-contained: it knows how to fetch its own data,
     * what layout to use, and how to render its cards. HomePage just orchestrates.
     *
     * @returns {RowDescriptor[]}
     */
    _getRowDescriptors() {
        /**
         * Descriptor array — sorted by `priority` below.
         * Priority 0 = first to render, higher numbers render after.
         * Equal priorities render in parallel within the same batch.
         */
        const descriptors = [];

        // Read user preference for homepage row items limit (defaults to 12)
        const homeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10);

        // ── Priority 0: My Media (Libraries) ──────────────────────────────────
        // Libraries are already fetched at pipeline start and stored in
        // this._libraries — the fetchFn just resolves from memory.
        const hideMyMedia = storage.getItem('pref:hideMyMedia') === 'true';
        if (!hideMyMedia) {
            descriptors.push({
                id: 'my-media',
                title: i18n.t('HeaderMyMedia'),
                priority: 0,
                layout: 'landscape',
                cardType: 'library',
                contextType: 'library',
                // Libraries are loaded upfront; fetchFn is a synchronous-style wrapper
                fetchFn: async () => {
                    if (this._libraries.length === 0) return null;

                    // Filter out Live TV if the user has disabled it in settings
                    const hideLiveTv = storage.getItem('pref:hideLiveTvInMyMedia') === 'true';
                    if (hideLiveTv) {
                        return this._libraries.filter((lib) => lib.CollectionType !== 'livetv');
                    }

                    return this._libraries;
                }
            });
        }

        // ── Priority 1: Continue Watching & Next Up ──────────────────────────
        const mergeResumeNextUp = shouldMergeResumeNextUp();

        // ── Priority 1: Trending / Em Alta (Movies & Series custom slots) ───
        // Shared memoized promise to avoid duplicate recursive collections queries
        // across concurrent Movie & Series trending descriptors.
        let sharedCollectionsPromise = null;
        const getSharedCollections = () => {
            if (!sharedCollectionsPromise) {
                // Fetch BoxSets and Playlists recursively once and share among descriptors
                sharedCollectionsPromise = api
                    .getItems({
                        IncludeItemTypes: 'BoxSet,Playlist',
                        Recursive: true,
                        EnableTotalRecordCount: false
                    })
                    .then((res) => res?.Items || [])
                    .catch((err) => {
                        log.warn('Failed to query smart collections for trending rows:', err);
                        return [];
                    });
            }
            return sharedCollectionsPromise;
        };

        // Check if user enabled custom collection name headers
        const useTrendingColName = storage.getItem('pref:useTrendingCollectionName') === 'true';

        const createTrendingDescriptor = (id, type, settingKey, nameKey, defaultTitleKey) => {
            if (storage.getItem('pref:enableCollectionRows') !== 'true') return null;
            const settingVal = storage.getItem(settingKey) || 'none';
            if (settingVal === 'none') return null;

            const storedName = storage.getItem(nameKey);
            // If user selected a specific collection and custom name is requested, use its stored name immediately
            const title =
                useTrendingColName && settingVal !== 'auto' && settingVal !== 'top-rated' && storedName
                    ? storedName
                    : i18n.t(defaultTitleKey);

            const descriptor = {
                id,
                title,
                priority: 1,
                layout: 'portrait',
                cardType: 'poster',
                contextType: 'trending',
                fetchFn: async () => {
                    try {
                        // 1. If a specific collection or playlist ID is chosen, fetch directly from it
                        if (settingVal !== 'auto' && settingVal !== 'top-rated') {
                            let items = null;

                            try {
                                // Attempt fetching playlist items first; suppress unauthorized eviction if inaccessible
                                const plRes = await api
                                    .getPlaylistItems(
                                        settingVal,
                                        { Limit: homeRowLimit },
                                        { suppressUnauthorized: true, warnOnError: true }
                                    )
                                    .catch(() => null);
                                items = plRes?.Items;
                            } catch (_) {}

                            // If not a playlist or empty, query as collection/folder BoxSet
                            if (!items || items.length === 0) {
                                let boxRes = await api
                                    .getItems(
                                        {
                                            ParentId: settingVal,
                                            Limit: homeRowLimit,
                                            IncludeItemTypes: type,
                                            Fields: 'PrimaryImageAspectRatio,CanFilter,UserData',
                                            Recursive: true
                                        },
                                        { suppressUnauthorized: true, warnOnError: true }
                                    )
                                    .catch(() => null);
                                items = boxRes?.Items;

                                // Fallback without item type restriction if initial query was empty
                                if (!items || items.length === 0) {
                                    boxRes = await api
                                        .getItems(
                                            {
                                                ParentId: settingVal,
                                                Limit: homeRowLimit,
                                                Fields: 'PrimaryImageAspectRatio,CanFilter,UserData',
                                                Recursive: true
                                            },
                                            { suppressUnauthorized: true, warnOnError: true }
                                        )
                                        .catch(() => null);
                                    items = boxRes?.Items;
                                }
                            }

                            // If items were retrieved from the specified collection, return them
                            if (items && items.length > 0) {
                                return items;
                            }
                        }

                        // 2. If 'auto', search for matching SmartLists or Jellyfin collections
                        if (settingVal === 'auto') {
                            // Await the shared collections promise so only 1 network request is made
                            const collections = await getSharedCollections();
                            const keywords =
                                type === 'Movie'
                                    ? [/filmes?\s*em\s*alta/i, /em\s*alta/i, /trending.*movies?/i, /trending/i]
                                    : [
                                          /s[eé]ries?\s*em\s*alta/i,
                                          /tv.*trending/i,
                                          /trending.*shows?/i,
                                          /trending.*series/i
                                      ];

                            let smartCollection = null;
                            for (const pattern of keywords) {
                                smartCollection = collections.find((c) => pattern.test(c.Name || ''));
                                if (smartCollection) break;
                            }

                            if (smartCollection) {
                                log.info(`Found smart trending collection for ${type}: "${smartCollection.Name}"`);
                                // If preference is active, dynamically use the detected smart collection's name
                                if (useTrendingColName && smartCollection.Name) {
                                    descriptor.title = smartCollection.Name;
                                }

                                let items = null;
                                if (smartCollection.Type === 'Playlist') {
                                    // Query smart playlist items with unauthorized suppression
                                    const plRes = await api
                                        .getPlaylistItems(
                                            smartCollection.Id,
                                            {
                                                Limit: homeRowLimit
                                            },
                                            { suppressUnauthorized: true, warnOnError: true }
                                        )
                                        .catch(() => null);
                                    items = plRes?.Items;
                                } else {
                                    // Query collection items with unauthorized suppression
                                    let boxRes = await api
                                        .getItems(
                                            {
                                                ParentId: smartCollection.Id,
                                                Limit: homeRowLimit,
                                                IncludeItemTypes: type,
                                                Fields: 'PrimaryImageAspectRatio,CanFilter,UserData',
                                                Recursive: true
                                            },
                                            { suppressUnauthorized: true, warnOnError: true }
                                        )
                                        .catch(() => null);
                                    items = boxRes?.Items;

                                    // Secondary query without type filter if initially empty
                                    if (!items || items.length === 0) {
                                        boxRes = await api
                                            .getItems(
                                                {
                                                    ParentId: smartCollection.Id,
                                                    Limit: homeRowLimit,
                                                    Fields: 'PrimaryImageAspectRatio,CanFilter,UserData',
                                                    Recursive: true
                                                },
                                                { suppressUnauthorized: true, warnOnError: true }
                                            )
                                            .catch(() => null);
                                        items = boxRes?.Items;
                                    }
                                }

                                if (items && items.length > 0) {
                                    return items;
                                }
                            }
                        }

                        // 3. Fallback: Query top rated & popular items of the respective type
                        log.info(`Querying top rated ${type} for trending fallback`);
                        // In Jellyfin, Series items are folders (IsFolder: true).
                        // Applying Filters: 'IsNotFolder' would completely wipe out TV series results.
                        const queryParams = {
                            IncludeItemTypes: type,
                            SortBy: 'CommunityRating,PremiereDate',
                            SortOrder: 'Descending',
                            Recursive: true,
                            Limit: homeRowLimit
                        };
                        if (type !== 'Series') {
                            queryParams.Filters = 'IsNotFolder';
                        }

                        const fallbackRes = await api.getItems(queryParams);

                        return fallbackRes?.Items?.length > 0 ? fallbackRes.Items : null;
                    } catch (err) {
                        log.warn(`Failed to fetch trending ${type}:`, err);
                        return null;
                    }
                }
            };

            return descriptor;
        };

        const trendingMoviesDesc = createTrendingDescriptor(
            'trending',
            'Movie',
            'pref:trendingMoviesCollection',
            'pref:trendingMoviesCollectionName',
            'HeaderTrendingMovies'
        );

        const trendingSeriesDesc = createTrendingDescriptor(
            'trending-series',
            'Series',
            'pref:trendingSeriesCollection',
            'pref:trendingSeriesCollectionName',
            'HeaderTrendingSeries'
        );

        // ── Additional Custom Collection Rows ─────────────────────────────
        const customColRaw = storage.getItem('pref:customCollectionRows');
        let customCollections = [];
        if (customColRaw && storage.getItem('pref:enableCollectionRows') === 'true') {
            try {
                customCollections = JSON.parse(customColRaw);
                if (!Array.isArray(customCollections)) customCollections = [];
            } catch (_) {
                customCollections = [];
            }
        }

        const customCollectionDescriptors = customCollections.map((col) => {
            return {
                id: `collection-${col.id}`,
                title: col.name,
                priority: 1,
                layout: 'portrait',
                cardType: 'poster',
                contextType: 'collection',
                fetchFn: async () => {
                    try {
                        let items = null;

                        try {
                            // Query custom playlist items safely
                            const plRes = await api
                                .getPlaylistItems(
                                    col.id,
                                    { Limit: homeRowLimit },
                                    { suppressUnauthorized: true, warnOnError: true }
                                )
                                .catch(() => null);
                            items = plRes?.Items;
                        } catch (_) {}

                        // If not a playlist, query as a collection/library container
                        if (!items || items.length === 0) {
                            const boxRes = await api
                                .getItems(
                                    {
                                        ParentId: col.id,
                                        Limit: homeRowLimit,
                                        IncludeItemTypes: 'Movie,Series',
                                        Fields: 'PrimaryImageAspectRatio,CanFilter,UserData',
                                        Recursive: true
                                    },
                                    { suppressUnauthorized: true, warnOnError: true }
                                )
                                .catch(() => null);
                            items = boxRes?.Items;

                            // Secondary fallback query without type filters
                            if (!items || items.length === 0) {
                                const fallbackRes = await api
                                    .getItems(
                                        {
                                            ParentId: col.id,
                                            Limit: homeRowLimit,
                                            Fields: 'PrimaryImageAspectRatio,CanFilter,UserData',
                                            Recursive: true
                                        },
                                        { suppressUnauthorized: true, warnOnError: true }
                                    )
                                    .catch(() => null);
                                items = fallbackRes?.Items;
                            }
                        }

                        return items?.length > 0 ? items : null;
                    } catch (err) {
                        log.warn(`Failed to fetch custom collection ${col.name}:`, err);
                        return null;
                    }
                }
            };
        });

        if (mergeResumeNextUp) {
            descriptors.push({
                id: 'resume',
                title: i18n.t('HeaderContinueWatching'),
                priority: 1,
                layout: 'landscape',
                cardType: 'resume',
                contextType: 'resume',
                fetchFn: async () => {
                    // ──────────────────────────────────────────────────────────
                    // STAGE 0: Preference Parsing & Cutoff Computation
                    // ──────────────────────────────────────────────────────────
                    // Retrieve configured maximum inactivity cutoff limit for Next Up items.
                    // If configured, shows whose parent series have been inactive longer than
                    // this period must not be surfaced in the merged dashboard row.
                    const maxDays = parseInt(storage.getItem('pref:nextUpMaxDays'), 10);
                    const daysLimit = isNaN(maxDays) ? 365 : maxDays;
                    // Include SeriesPrimaryImageTag and backdrop image tags so landscape cards have complete artwork metadata
                    const mergedParams = {
                        limit: homeRowLimit,
                        // Append rating fields when card rating badges are enabled, so the merged
                        // continue/next-up row already carries scores without an extra round-trip.
                        fields: `Overview,SeriesPrimaryImageTag,SeriesThumbImageTag,ParentThumbImageTag,BackdropImageTags,ParentBackdropImageTags${storage.getItem('pref:cardRatingsEnabled') === 'true' ? ',CommunityRating,CriticRating' : ''}`
                    };

                    // Retrieve configured mark as watched threshold fraction and percentage
                    const thresholdFraction = PlayerSettings.getWatchedThresholdFraction();
                    const watchedThresholdPct = Math.round(thresholdFraction * 100);

                    // Pass watched threshold percentage to companion plugin
                    mergedParams.watchedThreshold = watchedThresholdPct;

                    // Calculate cutoff threshold timestamp if a positive limit is enforced
                    let cutoffIso = null;
                    if (daysLimit > 0) {
                        const cutoff = new Date();
                        cutoff.setDate(cutoff.getDate() - daysLimit);
                        cutoffIso = cutoff.toISOString();
                        // Provide both casing formats to support Jellyfin and companion plugin routing conventions
                        mergedParams.nextUpDateCutoff = cutoffIso;
                        mergedParams.NextUpDateCutoff = cutoffIso;
                    }

                    // Try to query the custom server-side merged endpoint first to speed up load times
                    try {
                        log.info('Attempting to fetch pre-merged continue/next-up rows from Litefin plugin');

                        // Consume the in-flight request fired by _fireRowPrefetch()
                        // (parallel with Views) instead of issuing a new one.
                        const preflight = this._consumePrefetch('merged');
                        const response = await (preflight || api.getMergedRows(mergedParams));

                        // Verify that response contains a valid Items array and no corrupted zero IDs.
                        // Older or misconfigured server plugins can return Id: "0", which causes broken routes.
                        const hasCorruptIds = response?.Items?.some((i) => !i.Id || i.Id === '0');
                        if (response && Array.isArray(response.Items) && !hasCorruptIds) {
                            // Defensively filter items to ensure finished items and items exceeding watched threshold are excluded
                            const filteredPluginItems = response.Items.filter((item) => {
                                // Exclude invalid items and container folders
                                if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder) {
                                    return false;
                                }

                                // Reconcile against recent authoritative playback stop state
                                this._reconcileItemPlaybackState(item);

                                // Exclude items already marked as watched/played
                                if (item.UserData?.Played) {
                                    return false;
                                }

                                // Exclude items that have reached or exceeded the configured watched threshold percentage
                                const positionTicks = item.UserData?.PlaybackPositionTicks || 0;
                                const runTimeTicks = item.RunTimeTicks || 0;
                                if (positionTicks > 0 && runTimeTicks > 0) {
                                    const progress = positionTicks / runTimeTicks;
                                    if (progress >= thresholdFraction) {
                                        return false;
                                    }
                                }

                                return true;
                            });

                            // Empty array from a healthy companion plugin means zero active items
                            // (e.g. after marking the last item played) — avoid firing legacy endpoints.
                            log.info('Successfully fetched and verified merged items from server-side Litefin plugin');
                            return filteredPluginItems.length > 0 ? filteredPluginItems : null;
                        }

                        if (hasCorruptIds) {
                            log.warn(
                                'Litefin plugin returned items with zero or missing IDs; falling back to client merge.'
                            );
                        }
                    } catch (err) {
                        // Fall back to client-side merge if the plugin is not installed or returns an error
                        log.warn(
                            'Litefin plugin endpoint failed or not installed. Falling back to client-side merge:',
                            err
                        );
                    }

                    // ──────────────────────────────────────────────────────────
                    // FALLBACK: Parallel Fetching of Base Data Lists
                    // ──────────────────────────────────────────────────────────
                    // We initiate simultaneous network requests for both in-progress items
                    // and next-up show items to optimize load times and keep the UI highly
                    // responsive under typical domestic network latency.
                    const [resumeRes, nextUpRes] = await Promise.all([
                        api.getResumeItems({ Limit: homeRowLimit }),
                        (async () => {
                            const params = { Limit: homeRowLimit };

                            // If a valid cutoff constraint is present, pass it along as an ISO date string.
                            if (cutoffIso) {
                                params.NextUpDateCutoff = cutoffIso;
                            }
                            return api.getNextUp(params);
                        })()
                    ]);

                    // Extract items list safely and tag them with a transient _isResume flag.
                    // Filter out finished items and items that have reached the configured watched threshold.
                    const resumeItems = (resumeRes?.Items || [])
                        .filter((item) => {
                            // Defensive guard: Drop non-playable container folders
                            if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder) {
                                return false;
                            }

                            // Reconcile against recent authoritative playback stop state
                            this._reconcileItemPlaybackState(item);

                            // Exclude items already marked as watched/played
                            if (item.UserData?.Played) {
                                return false;
                            }

                            // Exclude items that have reached or passed the configured watched threshold
                            const positionTicks = item.UserData?.PlaybackPositionTicks || 0;
                            const runTimeTicks = item.RunTimeTicks || 0;
                            if (positionTicks > 0 && runTimeTicks > 0) {
                                const progress = positionTicks / runTimeTicks;
                                if (progress >= thresholdFraction) {
                                    return false;
                                }
                            }

                            return true;
                        })
                        .map((item) => ({
                            ...item,
                            _isResume: true
                        }));

                    const nextUpItems = (nextUpRes?.Items || [])
                        .filter((item) => {
                            // Defensive guard: Drop non-playable container folders (e.g. Season/Series)
                            if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder)
                                return false;

                            // Reconcile against recent authoritative playback stop state
                            this._reconcileItemPlaybackState(item);

                            // Drop items already watched or completed
                            if (item.UserData?.Played) return false;

                            // Filter out next-up items that have already been partially played,
                            // as those are already accounted for in the continue watching row list.
                            const position = item.UserData?.PlaybackPositionTicks || 0;
                            return position === 0;
                        })
                        .map((item) => ({
                            ...item,
                            _isResume: false
                        }));

                    // ──────────────────────────────────────────────────────────
                    // STAGE 2: Fetching of Parent Show Activity Dates
                    // ──────────────────────────────────────────────────────────
                    // Because next-up episodes are unplayed by definition, their own
                    // LastPlayedDate is null or undefined. To perform chronological
                    // Plex-style sorting, we rank each series the way Jellyfin's own
                    // Next Up (and the Litefin plugin) does: by when its furthest-watched
                    // episode was played, so rewatching an earlier episode does not move
                    // the series up. Series without a date fall back to DateCreated below.
                    const seriesLastPlayedMap = await getSeriesLastWatchedDates(
                        nextUpItems.map((item) => item.SeriesId)
                    );

                    // ──────────────────────────────────────────────────────────
                    // STAGE 3: Merge, Deduplicate, and Interweave
                    // ──────────────────────────────────────────────────────────
                    // Combine the lists and de-duplicate by database Item ID.
                    const combined = [...resumeItems, ...nextUpItems];

                    const seen = new Set();
                    const deduplicated = combined.filter((item) => {
                        if (seen.has(item.Id)) return false;
                        seen.add(item.Id);
                        return true;
                    });

                    // ==========================================================
                    // PLEX-STYLE CHRONOLOGICAL SORTING
                    // ==========================================================
                    //
                    // Replicates Plex's signature dashboard logic by sorting the merged
                    // array descending based on when the show/movie was last interacted with.
                    // Instead of a rigid "all resume items first" block layout, this interweaves
                    // your partially played movies/episodes with the next upcoming episodes in
                    // the exact order they were last watched.
                    //
                    // Falls back to DateCreated (indexing date) or 0 (epoch) for safety.
                    deduplicated.sort((a, b) => {
                        // Retrieve or compute the most accurate activity timestamp available for item A.
                        let timeA = 0;
                        if (a._isResume && a.UserData?.LastPlayedDate) {
                            // If it's a resume item, we prioritize its direct, precise pause timestamp.
                            timeA = new Date(a.UserData.LastPlayedDate).getTime();
                        } else if (a.SeriesId && seriesLastPlayedMap[a.SeriesId]) {
                            // If it's a next-up item, we prioritize its series' furthest-watched episode play date.
                            timeA = seriesLastPlayedMap[a.SeriesId];
                        } else if (a.UserData?.LastPlayedDate) {
                            // Fallback to the item's own LastPlayedDate if available.
                            timeA = new Date(a.UserData.LastPlayedDate).getTime();
                        } else {
                            // Fallback to the media creation/indexing timestamp.
                            timeA = new Date(a.DateCreated || 0).getTime();
                        }

                        // Retrieve or compute the most accurate activity timestamp available for item B.
                        let timeB = 0;
                        if (b._isResume && b.UserData?.LastPlayedDate) {
                            // If it's a resume item, we prioritize its direct, precise pause timestamp.
                            timeB = new Date(b.UserData.LastPlayedDate).getTime();
                        } else if (b.SeriesId && seriesLastPlayedMap[b.SeriesId]) {
                            // If it's a next-up item, we prioritize its series' furthest-watched episode play date.
                            timeB = seriesLastPlayedMap[b.SeriesId];
                        } else if (b.UserData?.LastPlayedDate) {
                            // Fallback to the item's own LastPlayedDate if available.
                            timeB = new Date(b.UserData.LastPlayedDate).getTime();
                        } else {
                            // Fallback to the media creation/indexing timestamp.
                            timeB = new Date(b.DateCreated || 0).getTime();
                        }

                        // Sort descending: most recently active media at the start of the row.
                        return timeB - timeA;
                    });

                    // Return deduplicated results trimmed to homeRowLimit
                    const sliced = deduplicated.slice(0, homeRowLimit);
                    return sliced.length > 0 ? sliced : null;
                }
            });
            if (trendingMoviesDesc) {
                descriptors.push(trendingMoviesDesc);
            }
            if (trendingSeriesDesc) {
                descriptors.push(trendingSeriesDesc);
            }
            if (customCollectionDescriptors.length > 0) {
                descriptors.push(...customCollectionDescriptors);
            }
        } else {
            // Priority 1: Continue Watching (Separate)
            descriptors.push({
                id: 'resume',
                title: i18n.t('HeaderContinueWatching'),
                priority: 1,
                layout: 'landscape',
                cardType: 'resume',
                contextType: 'resume',
                fetchFn: async () => {
                    // Consume the in-flight request fired by _fireRowPrefetch()
                    // (parallel with Views) instead of issuing a new one.
                    const preflight = this._consumePrefetch('resume');
                    const res = await (preflight || api.getResumeItems({ Limit: homeRowLimit }));
                    if (!res?.Items?.length) return null;

                    // Defensively filter items using configured watched threshold
                    const thresholdFraction = PlayerSettings.getWatchedThresholdFraction();
                    const filtered = res.Items.filter((item) => {
                        // Drop invalid items and container folders
                        if (!item || item.IsFolder) return false;

                        // Reconcile against recent authoritative playback stop state
                        this._reconcileItemPlaybackState(item);

                        // Exclude items already marked as watched/played
                        if (item.UserData?.Played) return false;

                        // Exclude items that have reached or passed the watched threshold
                        const positionTicks = item.UserData?.PlaybackPositionTicks || 0;
                        const runTimeTicks = item.RunTimeTicks || 0;
                        if (positionTicks > 0 && runTimeTicks > 0) {
                            const progress = positionTicks / runTimeTicks;
                            if (progress >= thresholdFraction) return false;
                        }

                        return true;
                    });

                    return filtered.length > 0 ? filtered : null;
                }
            });

            // Priority 1: Trending / Em Alta (Movies & Series)
            if (trendingMoviesDesc) {
                descriptors.push(trendingMoviesDesc);
            }
            if (trendingSeriesDesc) {
                descriptors.push(trendingSeriesDesc);
            }
            if (customCollectionDescriptors.length > 0) {
                descriptors.push(...customCollectionDescriptors);
            }

            // Priority 1: Next Up (Separate)
            descriptors.push({
                id: 'next-up',
                title: i18n.t('NextUp'),
                priority: 1,
                layout: 'landscape',
                cardType: 'episode',
                contextType: 'nextUp',
                fetchFn: async () => {
                    const maxDays = parseInt(storage.getItem('pref:nextUpMaxDays'), 10);
                    const daysLimit = isNaN(maxDays) ? 365 : maxDays;

                    const params = { Limit: homeRowLimit };
                    if (daysLimit > 0) {
                        const cutoff = new Date();
                        cutoff.setDate(cutoff.getDate() - daysLimit);
                        params.NextUpDateCutoff = cutoff.toISOString();
                    }

                    // Consume the in-flight request fired by _fireRowPrefetch()
                    // (parallel with Views) instead of issuing a new one.
                    const preflight = this._consumePrefetch('nextUp');
                    const res = await (preflight || api.getNextUp(params));
                    if (!res?.Items?.length) return null;

                    const filtered = res.Items.filter((item) => {
                        // Defensive guard: Drop non-playable container folders (e.g. Season/Series)
                        if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder) return false;

                        // Reconcile against recent authoritative playback stop state
                        this._reconcileItemPlaybackState(item);

                        // Drop items already watched or completed
                        if (item.UserData?.Played) return false;

                        const position = item.UserData?.PlaybackPositionTicks || 0;
                        return position === 0;
                    });

                    return filtered.length > 0 ? filtered : null;
                }
            });
        }

        // ── Priority 2: Latest per library ───────────────────────────────────
        // Each library gets its own descriptor so they can render independently
        // as they resolve, rather than waiting for all libraries to finish.
        // Evaluate preference through the resolver to honor user setting and server fallback.
        const hidePlayedInLatest = this._shouldHidePlayedInLatest();

        for (const lib of this._libraries) {
            descriptors.push({
                id: `latest-${lib.Id}`,
                title: i18n.t('LatestFromLibrary', [lib.Name]),
                priority: 2,
                // Music, Live TV, Home Video, and Music Video libraries use square cards, everything else uses portrait
                /*
                 * ============================================================
                 * UI Layout Aspect Determination
                 * ============================================================
                 *
                 * should display items in card aspect ratios that match their
                 * media type semantics.
                 *
                 *   - Audio/Music albums, live tuner sources, personal/home
                 *     recordings, and music videos require a symmetrical
                 *     1:1 aspect ratio ("square") for ideal presentation.
                 *
                 *   - Movies and TV Shows align beautifully to a 2:3 aspect
                 *     ratio ("portrait" or "poster" card type).
                 */
                layout:
                    lib.CollectionType === 'musicvideos' || lib.CollectionType === 'homevideos'
                        ? 'landscape'
                        : lib.CollectionType === 'music' || lib.CollectionType === 'livetv'
                          ? 'square'
                          : 'portrait',
                cardType:
                    lib.CollectionType === 'musicvideos' || lib.CollectionType === 'homevideos'
                        ? 'thumb'
                        : lib.CollectionType === 'music' || lib.CollectionType === 'livetv'
                          ? 'square'
                          : 'poster',
                contextType: 'latest',
                fetchFn: async function () {
                    if (this._preFetchedItems) {
                        return this._preFetchedItems.length > 0 ? this._preFetchedItems : null;
                    }
                    try {
                        // Pass isPlayed: false to /Items/Latest when hiding played items.
                        // When false (showing all), omit isPlayed so both played and unplayed media are returned.
                        const params = hidePlayedInLatest ? { isPlayed: false } : {};
                        params.Limit = homeRowLimit;
                        const items = await api.getLatestItems(lib.Id, params);
                        return items?.length > 0 ? items : null;
                    } catch (e) {
                        log.warn(`Failed to load latest for ${lib.Name}`, e);
                        return null;
                    }
                }
            });
        }

        // ── Priority 2: Recommendation rows ──────────────────────────────────
        // Placed ahead of the per-library Latest rows so the default order puts them first.
        const recommendationDescriptors = this._getRecommendationDescriptors(homeRowLimit);
        if (recommendationDescriptors.length > 0) {
            const firstLatest = descriptors.findIndex((d) => d.priority >= 2);
            descriptors.splice(firstLatest < 0 ? descriptors.length : firstLatest, 0, ...recommendationDescriptors);
        }

        // ── Priority 2: Home Screen Sections server plugin rows ──────────────
        // Appended after the native rows; the layout editor can move or hide them.
        if (isHomeScreenSectionsEnabled(storage) && this._hssSections.length > 0) {
            descriptors.push(...this._getHssProvider().buildDescriptors(this._hssSections, homeRowLimit));
        }

        // Sort by ascending priority so we render in order
        descriptors.sort((a, b) => a.priority - b.priority);

        // ====================================================================
        // Layout Overrides for Modern Posters & Force Expandable Posters
        // ====================================================================
        // In Modern Posters layout or if Force Expandable Posters is active in Modern mode,
        // all horizontal rows (except My Media library row and Square rows) render as portrait posters.
        // ====================================================================
        const isModern = layoutManager.getLayout() === 'modern';
        const isModernPosters = layoutManager.getLayout() === 'modern-posters';
        const forceExpandablePosters = isModern && storage.getItem('pref:homeForceExpandablePosters') === 'true';
        if (forceExpandablePosters || isModernPosters) {
            for (const desc of descriptors) {
                // The "My Media" row uses library folder cards that must remain as static landscape cards
                // Square rows (music, livetv, etc.) remain square
                if (
                    desc.id !== 'my-media' &&
                    desc.layout !== 'square' &&
                    desc.cardType !== 'library' &&
                    desc.cardType !== 'square'
                ) {
                    desc.layout = 'portrait';
                    desc.cardType = 'poster';
                }
            }
        }

        // Apply dynamic user layout sorting and visibility filtering
        return homeLayoutManager.applyLayout(descriptors);
    }

    /**
     * Builds the recommendation rows: "Because you watched" plus the optional
     * actor / director / studio / genre rows. They share one set of excluded ids
     * and one serial queue, so no title appears in two rows, and one request
     * for recent plays. Row titles name the chosen source, so they are filled
     * in when the fetch resolves.
     *
     * @param {number} homeRowLimit
     * @returns {RowDescriptor[]}
     * @private
     */
    _getRecommendationDescriptors(homeRowLimit) {
        // --------------------------------------------------------------------
        // Master recommendation switch: if disabled, skip all recommendation rows completely
        // --------------------------------------------------------------------
        if (storage.getItem('pref:enableRecommendationRows') !== 'true') return [];

        const bywEnabled = storage.getItem('pref:becauseYouWatched') === 'true';
        const rowCount = clampRowCount(storage.getItem('pref:recommendationRowCount'));
        const tasteKinds = TASTE_KINDS.filter((kind) => storage.getItem(TASTE_PREF_KEYS[kind]) === 'true');
        if (!bywEnabled && tasteKinds.length === 0) return [];

        const exclude = new Set();
        const queue = createSerialQueue();
        const onError = (msg, err) => log.warn(msg, err);

        let playedPromise = null;
        const getPlayed = () => {
            if (!playedPromise) {
                // Query recently played history to feed recommendation algorithms.
                // Clear cached promise on failure so subsequent row retries can re-fetch.
                playedPromise = api
                    .getItems({
                        Filters: 'IsPlayed',
                        SortBy: 'DatePlayed',
                        SortOrder: 'Descending',
                        IncludeItemTypes: 'Movie,Episode',
                        Fields: 'SeriesId,SeriesName',
                        Limit: 60
                    })
                    .then((res) => res?.Items || [])
                    .catch((err) => {
                        playedPromise = null;
                        throw err;
                    });
            }
            return playedPromise;
        };

        const descriptors = [];

        if (bywEnabled) {
            const bywCount = rowCount;
            const loadBywRow = createBecauseWatchedLoader({
                getPlayed,
                getSimilar: async (id) => {
                    const res = await api.getSimilar(id, {
                        Limit: homeRowLimit + 6,
                        IncludeItemTypes: 'Movie,Series',
                        Fields: 'PrimaryImageAspectRatio,UserData'
                    });
                    return res?.Items || [];
                },
                onError,
                exclude,
                queue
            });

            for (let i = 0; i < bywCount; i++) {
                descriptors.push({
                    id: `${BYW_ROW_ID_PREFIX}${i + 1}`,
                    title: i18n.t('HeaderBecauseYouWatched'),
                    priority: 2,
                    layout: 'portrait',
                    cardType: 'poster',
                    contextType: 'suggestion',
                    fetchFn: async function () {
                        const row = await loadBywRow(i);
                        if (!row) return null;
                        this.title = i18n.t('SimilarTo', [row.sourceName]);
                        return row.items.slice(0, homeRowLimit);
                    }
                });
            }
        }

        if (tasteKinds.length > 0) {
            // Request canonical metadata fields including StudioItems for robust multi-server compatibility
            const detailFields = 'People,Studios,StudioItems,Genres,GenreItems,PrimaryImageAspectRatio';
            const tasteExclude = new Set();
            const getProfile = createTasteProfileProvider({
                getPlayed,
                getDetails: async (ids) => {
                    const res = await api.getItems({
                        Ids: ids.join(','),
                        Limit: ids.length,
                        SortBy: 'SortName',
                        Fields: detailFields
                    });
                    return res?.Items || [];
                },
                getFavorites: async () => {
                    const res = await api.getItems({
                        Filters: 'IsFavorite',
                        IncludeItemTypes: 'Movie,Series',
                        Limit: 20,
                        Fields: detailFields
                    });
                    return res?.Items || [];
                },
                exclude: tasteExclude,
                onError
            });

            const fetchByKind = async (kind, source) => {
                const params = {
                    IncludeItemTypes: 'Movie,Series',
                    Filters: 'IsUnplayed',
                    SortBy: 'Random',
                    // A wide pool: earlier rows claim titles, and a narrow pool (one director or studio)
                    // would otherwise drop below the minimum depending on which random titles they took.
                    Limit: homeRowLimit * 2 + 10,
                    Fields: 'PrimaryImageAspectRatio,UserData'
                };
                if (kind === 'actor' || kind === 'director') {
                    params.PersonIds = source.id;
                    params.PersonTypes = kind === 'actor' ? 'Actor' : 'Director';
                } else if (kind === 'studio') {
                    params.StudioIds = source.id;
                } else {
                    params.Genres = source.name;
                }
                const res = await api.getItems(params);
                return res?.Items || [];
            };

            // Taste rows only skip titles you already watched. They deliberately do not claim titles from
            // each other or from Because You Watched: rows load lazily in scroll order, and claiming made
            // a small pool (one director or studio) appear or vanish depending on what loaded first.
            const loadTasteRow = createTasteRowLoader({
                getProfile,
                fetchByKind,
                exclude: tasteExclude,
                claimTitles: false,
                queue,
                onError,
                rowLimit: homeRowLimit,
                onTrace: (msg) => log.info(`Recommendations ${msg}`)
            });

            for (const kind of tasteKinds) {
                for (let i = 0; i < rowCount; i++) {
                    descriptors.push({
                        id: `${RECO_ROW_ID_PREFIX}${kind}-${i + 1}`,
                        title: i18n.t(TASTE_HEADER_KEYS[kind]),
                        priority: 2,
                        layout: 'portrait',
                        cardType: 'poster',
                        contextType: 'suggestion',
                        fetchFn: async function () {
                            const row = await loadTasteRow(kind, i);
                            if (!row) return null;
                            this.title = i18n.t(TASTE_TITLE_KEYS[kind], [row.sourceName]);
                            return row.items.slice(0, homeRowLimit);
                        }
                    });
                }
            }
        }

        return descriptors;
    }

    // =========================================================================
    // Render Pipeline
    // =========================================================================

    /**
     * Fire the Continue Watching / Next Up prefetch (delegates to the shared
     * HomeRowPrefetch coordinator, which App.init also calls at the earliest
     * boot moment so the requests overlap the HomePage chunk download and
     * lazy style loading). Idempotent: if the requests are already in flight
     * for this user, this is a no-op and the row fetchFns consume the
     * in-flight promises via _consumePrefetch().
     * @private
     */
    _fireRowPrefetch() {
        fireHomeRowPrefetch(api._userId);
    }

    /**
     * Consume an in-flight prefetch promise armed by the HomeRowPrefetch
     * coordinator. Returns the promise (still pending or already settled)
     * exactly once - the key is nulled after read so a later pipeline run
     * cannot reuse a stale response. Awaiting a rejected prefetch rethrows
     * into the row's normal error handling.
     * @param {string} key - 'merged' | 'resume' | 'nextUp'
     * @returns {Promise<Object>|null}
     * @private
     */
    _consumePrefetch(key) {
        return consumeHomeRowPrefetch(key, api._userId);
    }

    /**
     * Entry point for the progressive render pipeline.
     *
     * Flow:
     *   1. Fetch core dependencies (user views / libraries).
     *   2. Insert skeleton rows immediately for a fast visual response.
     *   3. Build descriptors and group by priority.
     *   4. Render priority-0 group first, await, then fire the rest.
     *
     * This means the "My Media" row appears almost instantly, then
     * Continue Watching + Next Up appear together, then library rows
     * trickle in one by one as their API calls resolve.
     */
    async _startRenderPipeline() {
        // Clear any pending server-ready poll before starting a fresh pipeline run
        this._waitingForServerReady = false;
        this._stopServerReadyPolling();

        this.setLoading(true);
        this.hideError();

        // Capture auth snapshot before any requests (useful for error messages)
        const preAuth = {
            uid: api._userId,
            dev: api._deviceId,
            hasTok: !!api._accessToken
        };

        try {
            log.info(`Starting progressive render pipeline for user ${preAuth.uid}`);

            // ─── Step 0: Try to restore from cached data ────────────────────
            // On back-navigation, avoid all network calls and render from cache.
            const cache = this._getValidCache();
            this._wasPageCached = !!cache;

            // Track promises for hero carousel, library thumb enrichment, and
            // Home Screen Sections so we only await what is needed before reveal.
            let heroPromise = null;
            let enrichPromise = null;
            let hssPromise = null;
            let deferredHssPromise = null;

            if (cache) {
                log.info('Restoring homepage from cache');
                this._restoreFromCache(cache);
                this._hssSections = cache.hssSections || [];

                // Re-initialize the hero carousel from cached items — no API call needed.
                // The enableHero preference is re-checked so the user's current setting
                // is always honoured even after a settings change between navigations.
                const enableHero = layoutManager.isHeroCarouselEnabled();
                if (enableHero && cache.heroItems && cache.heroItems.length > 0) {
                    this._initHeroCarouselFromItems(cache.heroItems);
                    // Items cached before the plugin system was ready have no ratings yet
                    if (cache.heroItems.some((item) => !item._mdbMetadata)) {
                        this._scheduleHeroMdbEnrichment(cache.heroItems);
                    }
                }
            } else {
                // ─── Step 0.5: Fire resume/next-up prefetch in parallel ──────
                // The Views request below gates descriptor construction and
                // every library row, but the Continue Watching / Next Up rows
                // do not depend on it. Fire their requests NOW so all three
                // overlap on the wire instead of serializing behind the ~2s
                // Views round-trip; the row fetchFns consume the in-flight
                // promises via _consumePrefetch().
                this._fireRowPrefetch();

                // Kick off the Home Screen Sections list request in parallel with
                // Views; it resolves to [] on any failure and never rejects.
                // Whether we block the splash screen on it is decided in Step 3
                // once we know the user's native row count and saved layout order.
                hssPromise = this._loadHomeScreenSections();

                // ─── Step 1: Load core dependencies ──────────────────────────────
                // Libraries are shared across multiple descriptors.
                // Check in-memory state cache first to avoid redundant network calls
                // within the same app session.
                const cachedLibs = state.get('home:libraries');
                if (cachedLibs && cachedLibs.length > 0) {
                    this._libraries = cachedLibs;
                } else {
                    const viewsResponse = await api.getUserViews();
                    this._libraries = viewsResponse.Items || [];
                    if (this._libraries.length > 0) {
                        state.set('home:libraries', this._libraries);
                    }
                }

                if (!this._isMounted) return;

                // ─── Step 1b: Prune stale libThumb:* cache keys ──────────────────
                // If a library was removed from Jellyfin, its cached thumbnail URL
                // stays in localStorage forever. We run a quick Set-lookup against
                // the IDs we just fetched and evict any orphaned keys via StorageService
                // (which correctly updates the in-memory cache, not just disk).
                const currentLibraryIds = new Set(this._libraries.map((l) => l.Id));
                storage
                    .keys()
                    .filter((k) => k.startsWith('libThumb:'))
                    .forEach((k) => {
                        const id = k.replace('libThumb:', '');
                        if (!currentLibraryIds.has(id)) {
                            log.info(`Pruning stale libThumb for removed library: ${id}`);
                            storage.removeItem(k);
                        }
                    });

                // ─── Step 2: Hero Carousel (fire in background) ──────────────────
                // Hero does not depend on libraries — fetch it in parallel but do NOT
                // await it here so row rendering starts immediately. It populates the
                // hero placeholder when its data arrives.
                // Insert a static placeholder so the hero area is sized correctly
                // while data loads (no animated shimmer — just dark rectangles).
                const enableHero = layoutManager.isHeroCarouselEnabled();
                if (enableHero) {
                    this._insertHeroSkeleton();
                    heroPromise = this._loadHeroCarousel().catch((err) => log.error('Hero carousel failed', err));
                }

                // ─── Step 2b: Fire library thumb enrichment (parallel) ──────────
                // Libraries are available — start enrichment immediately so the
                // dynamic thumb URLs resolve before the library row renders below.
                const thumbMode = storage.getItem('pref:libraryThumbMode') || 'off';
                if ((thumbMode === 'static' || thumbMode === 'dynamic') && this._libraries.length > 0) {
                    enrichPromise = this._enrichLibrariesWithDynamicThumbs(this._libraries, thumbMode).catch((err) =>
                        log.warn('Background thumb enrichment failed', err)
                    );
                }
            }

            // ─── Step 3: Build descriptors ────────────────────────────────────
            // Build native descriptors first so we can check whether any Home
            // Screen Sections row can land in the initial eager viewport or
            // matches the saved focus target before deciding to block on it.
            let descriptors = this._getRowDescriptors();

            // Validate focus target against the known descriptors (and retain
            // HSS focus targets until we decide whether to await HSS below).
            const lastFocusedObj = state.get('home:lastFocusedItem');

            if (!cache && hssPromise) {
                if (this._needsHssBeforeSplash(descriptors, lastFocusedObj)) {
                    // An HSS row may appear above the fold, is the saved focus
                    // target, or we have fewer than EAGER_ROW_COUNT native rows
                    // — await the section list now so initial layout is stable.
                    this._hssSections = await hssPromise;
                    if (!this._isMounted) return;
                    descriptors = this._getRowDescriptors();
                } else {
                    // All HSS rows sit below the eager slice: let Home reveal
                    // immediately and splice them into the deferred queue once
                    // the background /HomeScreen/Meta + Sections calls settle.
                    deferredHssPromise = hssPromise;
                }
            }

            // If restored from cache, replace fetchFns with cached item arrays
            if (cache) {
                this._applyCachedRowData(descriptors, cache.rows, cache.rowTitles);
            }

            // Validate focus target exists in the generated descriptors
            if (lastFocusedObj && lastFocusedObj.rowId) {
                const rowExists = descriptors.some((d) => d.id === lastFocusedObj.rowId);
                if (!rowExists) {
                    state.delete('home:lastFocusedItem');
                }
            }

            if (descriptors.length === 0) {
                this.showError(i18n.t('NoLibraries'));
                this._hideSplash();
                return;
            }

            // ─── Step 4: Batch pre-fetch latest library rows via plugin ──────────
            // Pre-loads all latest rows across libraries in one round-trip.
            // Executed early so network latency overlaps with initial setup.
            //
            // If the homepage was restored from in-memory cache, all descriptors
            // already have their items populated via _applyCachedRowData().
            // Bypassing this network request during cache restoration ensures that
            // returning to the home screen is instantaneous and never stalled by
            // server delays, socket saturation, or network timeouts.
            if (!cache) {
                await this._preFetchLatestRows(descriptors);
            }

            // ─── Step 5: Partition eager vs deferred rows in natural user order ─
            // The `descriptors` array is already ordered by homeLayoutManager.applyLayout()
            // according to the user's custom configuration.
            //
            // To ensure the visual row order in the DOM strictly mirrors the user's
            // preference (e.g. moving "My Media" or any library to the very bottom),
            // we partition rows strictly along their sequence in `descriptors` rather than
            // segregating by static priority numbers.
            const hasFocusTarget = this._pendingNavState || state.get('home:lastFocusedItem');
            const savedFocusObj =
                storage.getItem('pref:disableFocusRestore') !== 'true' ? state.get('home:lastFocusedItem') : null;
            const targetRowId = savedFocusObj ? savedFocusObj.rowId : null;
            const targetIndex = targetRowId ? descriptors.findIndex((d) => d.id === targetRowId) : -1;

            // Determine how many rows to mount eagerly at page startup.
            // Always mounts EAGER_ROW_COUNT (3) plus any focus restoration target, and
            // contiguously includes pre-fetched / in-memory core rows (up to
            // EAGER_PREFETCH_CAP = 7) before hiding the splash screen so pre-fetched
            // rows never trigger late DOM insertions mid-scroll.
            const eagerCount = this._resolveEagerRowCount(descriptors, targetIndex);

            // Slice out the eager descriptors and queue the remaining for deferred loading.
            // Filter out any descriptor the registry already rendered (e.g. rows
            // restored from the page cache) — leaving them in the queue creates
            // dead duplicates that waste batch cycles and poison autofocus.
            const eagerDescriptors = descriptors.slice(0, eagerCount);
            this._deferredDescriptors = descriptors.slice(eagerCount).filter((d) => !this._rowRegistry.has(d.id));
            this._nextDeferredDescIndex = 0;

            // ─── Step 5.5: Insert skeletons in exact natural order ───────────
            // Skeletons for all eager rows are inserted in exact sequence into #home-rows.
            // Because each row replaces its own placeholder via data-row-id, DOM ordering
            // remains 100% stable regardless of which network request finishes first.
            this._insertSkeletonRows(eagerDescriptors);

            // ─── Step 6: Render eager rows + hero carousel in parallel ───────
            // All eager rows (and hero carousel) are kicked off and awaited BEFORE
            // revealing the page so the initial screen paints cleanly without flash.
            const eagerPromises = eagerDescriptors.map((d) => this._loadAndRenderRow(d));
            if (heroPromise) {
                eagerPromises.push(heroPromise);
            }
            if (enrichPromise) {
                eagerPromises.push(enrichPromise);
            }
            // Spread pre-fetched/cached eager row builds across macrotask ticks so
            // Tizen Chromium never stacks 6+ VirtualCardRow mounts in one Long Task.
            this._rowRenderGateActive = true;
            this._hasRenderedRowInTurn = false;
            try {
                await Promise.all(eagerPromises);
            } finally {
                this._rowRenderGateActive = false;
                this._hasRenderedRowInTurn = false;
            }
            if (!this._isMounted) return;

            // Let Chromium finish fetching and off-thread decoding the initially
            // mounted cards across all eager rows (including rows below 1080px)
            // behind the splash screen for a tight bounded window so the user's
            // very first downward scroll hits pre-decoded GPU textures.
            const rowsContainer = this.$('#home-rows');
            if (rowsContainer && typeof lazyLoader.waitForContainerDecode === 'function') {
                await lazyLoader.waitForContainerDecode(rowsContainer, 650);
                if (!this._isMounted) return;
            }

            // Dismiss the loading spinner now that critical content is rendered.
            // If there's a focus target, _hideSplash() in Step 7 handles it after
            // focus restoration — so we only dismiss here when there's no target.
            if (!hasFocusTarget) {
                this.setLoading(false);
            }

            // ─── Step 7: Hide splash early + restore focus ───────────────────
            // At this point the eager rows are visible. Reveal the page
            // so the user can start interacting while remaining rows load.
            requestAnimationFrame(() => {
                if (!this._isMounted) return;

                try {
                    // Safety net: if no row triggered _tryInitializeFocus during eager render,
                    // initialize on first available row.
                    if (!this._focusInitialized) {
                        this._tryInitializeFocus(this.$('#home-rows'));
                    }

                    // ============================================================
                    // Focus Trap Awareness
                    // ============================================================
                    // If a modal or focus trap (such as the ExitDialog) is currently
                    // active on screen because the user rapidly pressed Back upon
                    // returning to HomePage, do NOT steal focus or change sections.
                    // Keep _pendingFocusRestore intact so that it executes cleanly
                    // if/when the user dismisses the dialog via 'focus:trapPopped'.
                    // ============================================================
                    if (!focusManager.isTrapped()) {
                        // Execute any pending focus restoration callback
                        if (typeof this._pendingFocusRestore === 'function') {
                            this._pendingFocusRestore();
                            this._pendingFocusRestore = null;
                        }

                        // Final fallback: if nothing focused yet, go to sidebar
                        if (!focusManager.getActiveSection() && !focusManager.getFocused()) {
                            this.setActiveSection('sidebar');
                        }
                    } else {
                        log.info('Modal trap active during Step 7 - deferring homepage focus restoration');
                    }
                } catch (err) {
                    log.error('Focus restoration failed, hiding splash anyway', err);
                }

                this._hideSplash();
            });

            // ─── Step 9: Setup lazy-loading for remaining deferred rows ──────
            // On compact layouts where only eager rows render or before deferred batches load,
            // ensure cache serialization runs shortly after mount (500ms) so rapid navigation
            // (/home -> /library) preserves cache for instant back-navigation.
            this._eagerCacheTimer = setTimeout(() => {
                this._eagerCacheTimer = null;
                if (this._isMounted && !this._wasPageCached) {
                    this._cacheHomeState();
                }
            }, 500);

            if (this._deferredDescriptors.length > 0) {
                this._setupHomeScrollObserver();
                this._scheduleHomeIdlePrefetch(350);
                this._scheduleDeferredNetworkPrefetch(300);
            } else {
                // All rows mounted eagerly: finalize readiness and schedule prompt cache refresh
                this.restoreScrollFocusWhenReady();
                this.markReady();
                this._scheduleDeferredBatchCacheRefresh();
            }

            // Attach non-blocking Home Screen Sections insertion after Step 5/9
            // so _deferredDescriptors and observers are already initialized even
            // if the background request finished during Step 6.
            if (deferredHssPromise) {
                deferredHssPromise.then((sections) => {
                    this._appendDeferredHssSections(sections);
                });
            }
        } catch (error) {
            log.error('Pipeline failed', error);

            // Check for network/server-offline errors
            if (error.name === 'ServerUnreachableError' || error.isNetworkError) {
                log.warn('Server unreachable. Redirecting to OfflinePage with returnUrl set to /home.');
                state.set('server:offline', true);
                state.set('server:connected', false);
                state.set('offline:returnPath', '/home');
                router.navigate('/offline?returnUrl=%2Fhome', { replace: true });
                return;
            }

            // Handle HTTP 503 when Jellyfin is still starting up (e.g. after Wake-on-LAN
            // or launching the app concurrently with the server). Reveal the UI so navigation
            // and exit remain responsive, and probe every 5s until the server is ready.
            if (error && error.status === 503) {
                log.warn('Server is still loading (HTTP 503). Starting 5s readiness probe...');
                this._waitingForServerReady = true;
                const loadingMessage = error.message
                    ? `Jellyfin Server is loading. Waiting for server... ${error.message}`
                    : 'Jellyfin Server is loading. Waiting for server...';
                this.showError(loadingMessage);
                this._hideSplash();
                this._startServerReadyPolling();
                return;
            }

            // Show error with auth debug info
            const debug = `UID:${preAuth.uid} Dev:${preAuth.dev} Tok:${preAuth.hasTok ? 'OK' : 'MISS'}`;
            const status = error.status ? `HTTP ${error.status}` : 'ERR';
            this.showError(`${status}: ${error.message} [${debug}]`);
            this._hideSplash();
        }
    }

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
    }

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

    /**
     * Serializes row DOM builds across separate macrotask turns when a parallel
     * batch resolves together (e.g. cached or `/Litefin/Items/Latest` rows).
     * The first row renders synchronously without delay; each subsequent row
     * yields via `setTimeout(0)` so input/compositing never wait behind 6+ rows.
     *
     * @private
     * @returns {Promise<void>}
     */
    _acquireRowRenderTurn() {
        const nextTurn = this._rowRenderQueue.then(() => {
            if (!this._isMounted || !this._rowRenderGateActive) {
                return undefined;
            }
            if (!this._hasRenderedRowInTurn) {
                this._hasRenderedRowInTurn = true;
                return undefined;
            }
            return new Promise((resolve) => setTimeout(resolve, 0));
        });
        // Keep queue settled even if an upstream caller is interrupted
        this._rowRenderQueue = nextTurn.catch(() => {});
        return nextTurn;
    }

    /**
     * Loads data for a single row descriptor, then replaces its skeleton
     * placeholder with the fully rendered VirtualCardRow.
     *
     * This is the core of the progressive render pattern. Each row is
     * completely independent — a slow network request for one row does NOT
     * block other rows from appearing.
     *
     * @param {RowDescriptor} descriptor
     * @returns {Promise<boolean>} true when the row was actually rebuilt from
     *   fresh data this call; false when it was skipped (duplicate, empty, or failed)
     */
    async _loadAndRenderRow(descriptor) {
        if (!this._isMounted) return false;

        // Defensive guard: if row is already fully rendered in the registry, avoid duplicate load
        if (this._rowRegistry.has(descriptor.id)) {
            return false;
        }

        try {
            // Fetch this row's data via its individual fetch function.
            // A background prefetch (see _prefetchRow) may already have the request
            // in flight — reuse that promise so the network round-trip overlaps
            // with whatever triggered this load instead of restarting from zero.
            const items = await (descriptor._prefetchPromise || descriptor.fetchFn());

            if (!this._isMounted) return false;

            // If the fetch returned no items, remove the skeleton placeholder
            if (!items || items.length === 0) {
                // Drop the skeleton's FocusManager registration before removing
                // its DOM container (skeleton sections are real nav targets now)
                focusManager.unregister(`home-row-${descriptor.id}`);
                const placeholder = this.$(`[data-row-id="${descriptor.id}"]`);
                if (placeholder) {
                    placeholder.remove();
                }
                log.debug(`Row "${descriptor.id}" has no items, removed placeholder.`);
                this._checkFocusRestoration(descriptor.id, false);

                // Relink remaining rows so the new top row connects to home-hero
                const container = this.$('#home-rows');
                if (container) {
                    const firstRow =
                        container.querySelector('section[data-row-id]:not(.media-row--skeleton)') ||
                        container.querySelector('section[data-row-id]');
                    if (firstRow) {
                        const firstRowId = firstRow.getAttribute('data-row-id');
                        this._relinkAdjacentSections(container, firstRow, firstRowId);
                    }
                }
                return false;
            }

            // Wait for our staggered macrotask turn when batch-mounting multiple rows
            if (this._rowRenderGateActive) {
                await this._acquireRowRenderTurn();
                if (!this._isMounted || this._rowRegistry.has(descriptor.id)) {
                    return false;
                }
            }

            // Find the placeholder and replace it with a live row
            this._renderRow(descriptor, items);

            // Gate speculative image pre-warming behind idleGate so row card decoding
            // and ScrollController animations on /home never compete with background bursts.
            const prewarmTask = idleGate.runWhenIdle(
                () => {
                    if (this._isMounted) {
                        this._preWarmImagesForRow(descriptor, items);
                    }
                },
                4000,
                0
            );
            if (prewarmTask && this._rowPrewarmTasks) {
                this._rowPrewarmTasks.push(prewarmTask);
            }
            this._checkFocusRestoration(descriptor.id, true);
            return true;
        } catch (error) {
            log.error(`Failed to load row "${descriptor.id}"`, error);

            // Remove the failed row's skeleton so we don't show an empty shimmer forever
            focusManager.unregister(`home-row-${descriptor.id}`);
            const placeholder = this.$(`[data-row-id="${descriptor.id}"]`);
            if (placeholder) {
                placeholder.remove();
            }
            this._checkFocusRestoration(descriptor.id, false);
            return false;
        }
    }

    /**
     * Starts a single row's network fetch in the background WITHOUT touching the
     * DOM or consuming the deferred queue. The resulting promise is cached on the
     * descriptor so the later real load (_loadAndRenderRow) reuses it.
     *
     * This lets the network round-trip overlap with an in-flight scroll animation:
     * the data can be fully received by the time the scroll settles, so the
     * boundary keypress (D-pad past the last rendered row) no longer waits for a
     * network request before focus can move.
     *
     * @param {RowDescriptor} descriptor
     */
    _prefetchRow(descriptor) {
        if (descriptor._prefetchPromise) return descriptor._prefetchPromise;
        descriptor._prefetchPromise = descriptor.fetchFn().catch((err) => {
            log.warn(`Prefetch failed for row "${descriptor.id}"`, err);
            return null;
        });
        return descriptor._prefetchPromise;
    }

    /**
     * Loads remaining priority groups in the background after the splash overlay
     * has been hidden. Rows within each priority group fire in parallel, but groups
     * run sequentially to avoid overwhelming the TV's limited HTTP connection pool.
     *
     * Once all background rows complete, runs post-render cleanup (prewarm scroll
     * cache, markReady, save page cache, library thumb enrichment).
     *
     * @param {number[]} remainingPriorities - Priority values to load
     * @param {Map<number, RowDescriptor[]>} priorityGroups
     */
    /**
     * Pre-fetches all visible latest library rows in 1 single HTTP request via Litefin plugin.
     * @param {RowDescriptor[]} descriptors
     */
    async _preFetchLatestRows(descriptors) {
        const useBatchPlugin = storage.getItem('pref:useBatchLatestPlugin') !== 'false';
        if (!useBatchPlugin) return;

        const latestDescriptors = (descriptors || []).filter((d) => d.id?.startsWith('latest-'));
        if (latestDescriptors.length === 0) return;

        const libraryIds = latestDescriptors.map((d) => d.id.replace('latest-', ''));
        // Resolve whether watched content should be omitted from batch pre-fetch
        const hidePlayed = this._shouldHidePlayedInLatest();
        // Ensure we read the canonical pref:homeRowsLimit user preference (defaulting to 12)
        const homeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || '12', 10);

        try {
            const batchMap = await api.getBatchLatest(libraryIds, {
                limit: homeRowLimit,
                // Append rating fields when card rating badges are enabled, so the
                // pre-fetched latest rows already carry the scores they need to render.
                fields: `BackdropImageTags,ParentBackdropImageTags,Tags,Status,EndDate,SeriesPrimaryImageTag${storage.getItem('pref:cardRatingsEnabled') === 'true' ? ',CommunityRating,CriticRating' : ''}`,
                ...(hidePlayed ? { isPlayed: false } : {})
            });

            if (batchMap) {
                const normalizedMap = {};
                for (const [key, val] of Object.entries(batchMap)) {
                    normalizedMap[key.replace(/-/g, '').toLowerCase()] = val;
                }

                latestDescriptors.forEach((d) => {
                    const libId = d.id.replace('latest-', '').replace(/-/g, '').toLowerCase();
                    if (normalizedMap[libId]) {
                        const items = normalizedMap[libId];
                        items.forEach((item) => {
                            if (item.Id) item.Id = String(item.Id).replace(/-/g, '').toLowerCase();
                            if (item.ServerId) item.ServerId = String(item.ServerId).replace(/-/g, '').toLowerCase();
                        });
                        d._preFetchedItems = items;
                    }
                });
            }
        } catch (err) {
            log.debug('Batch latest pre-fetch skipped or unavailable', err);
        }
    }

    /**
     * Loads remaining priority groups in the background after the splash overlay
     * has been hidden. Rows within each priority group fire in parallel, but groups
     * run sequentially to avoid overwhelming the TV's limited HTTP connection pool.
     *
     * Once all background rows complete, runs post-render cleanup (prewarm scroll
     * cache, markReady, save page cache, library thumb enrichment).
     *
     * @param {number[]} remainingPriorities - Priority values to load
     * @param {Map<number, RowDescriptor[]>} priorityGroups
     */
    async _loadBackgroundRows(remainingPriorities, priorityGroups) {
        for (const p of remainingPriorities) {
            if (!this._isMounted) return;
            const group = priorityGroups.get(p);
            if (group) {
                // Stagger row DOM mounts when a priority bucket contains multiple rows
                if (group.length > 1) {
                    this._rowRenderGateActive = true;
                    this._hasRenderedRowInTurn = false;
                }
                try {
                    await Promise.all(group.map((d) => this._loadAndRenderRow(d)));
                } finally {
                    this._rowRenderGateActive = false;
                    this._hasRenderedRowInTurn = false;
                }
            }
        }

        // ─── Post-background cleanup ──────────────────────────────────────
        if (!this._isMounted) return;

        // Mark ready right away and defer the full-row offsetTop walk + cache
        // write until idle so scrolling stays free of synchronous layout flushes.
        this.restoreScrollFocusWhenReady();
        this.markReady();
        this._scheduleDeferredBatchCacheRefresh();
    }

    // =========================================================================
    // Scroll-Triggered Lazy Row Loading (Priority-2 / Library Rows)
    // =========================================================================

    /**
     * Fetches and renders the next batch of deferred P2 descriptors.
     *
     * Called by:
     *   - The IntersectionObserver sentinel when the user scrolls near the bottom.
     *   - The D-pad leaveDown hook on the last rendered live row.
     *   - The idle prefetch timer (shortly after initial rows are painted).
     *
     * @param {boolean} [autoFocus=false] - Whether to move D-pad focus to the
     *   first newly rendered row (true when triggered by D-pad leaveDown).
     */
    async _loadNextDeferredBatch(autoFocus = false) {
        // Guard against concurrent fetches and stale callbacks after navigation
        if (this._isDeferredLoading || !this._isMounted) return;
        if (this._nextDeferredDescIndex >= this._deferredDescriptors.length) return;

        // If viewport is actively running a scroll animation and this isn't an explicit
        // user navigation request (autoFocus), defer the DOM render until scrolling settles.
        // Asynchronous network prefetching starts immediately so network latency overlaps
        // with the animation rather than stalling after the scroll finishes.
        const isScrollAnimating =
            (scrollController && scrollController.isAnimating) ||
            (typeof window !== 'undefined' && window.__scrollController && window.__scrollController.isAnimating);

        if (!autoFocus && isScrollAnimating) {
            // Kick off asynchronous HTTP prefetch for the next batch immediately
            const peekStart = this._nextDeferredDescIndex;
            const peekEnd = Math.min(peekStart + DEFERRED_BATCH_SIZE_BACKGROUND, this._deferredDescriptors.length);
            const peekBatch = this._deferredDescriptors.slice(peekStart, peekEnd);
            for (const d of peekBatch) {
                this._prefetchRow(d);
            }

            // Register a single-shot listener to mount immediately once the current scroll step finishes
            if (!this._pendingScrollFinishedBatch) {
                this._pendingScrollFinishedBatch = true;
                const onScrollFinish = () => {
                    this._pendingScrollFinishedBatch = false;
                    eventBus.off('scroll:finished', onScrollFinish);
                    if (
                        this._isMounted &&
                        !this._isDeferredLoading &&
                        this._nextDeferredDescIndex < this._deferredDescriptors.length
                    ) {
                        this._loadNextDeferredBatch(false);
                    }
                };
                eventBus.once('scroll:finished', onScrollFinish);
            }
            return;
        }

        this._isDeferredLoading = true;
        if (typeof markPerfOperation === 'function') markPerfOperation('HomePage._loadNextDeferredBatch');

        // Check if a pending boundary Down press requested autofocus
        let shouldAutoFocus = Boolean(autoFocus || this._autoFocusOnLoad);
        this._autoFocusOnLoad = false;

        // Slice out the next batch from the deferred descriptor queue.
        // Explicit user triggers consume DEFERRED_BATCH_SIZE (2) to ensure a smooth cushion
        const batchSize = shouldAutoFocus ? DEFERRED_BATCH_SIZE : DEFERRED_BATCH_SIZE_BACKGROUND;
        const startIdx = this._nextDeferredDescIndex;
        const endIdx = Math.min(startIdx + batchSize, this._deferredDescriptors.length);
        const batch = this._deferredDescriptors.slice(startIdx, endIdx);
        this._nextDeferredDescIndex = endIdx;

        log.debug(`Loading deferred batch [${startIdx}–${endIdx - 1}] (${batch.length} rows)`);

        // Insert placeholder sections for all batch rows up-front so
        // layout doesn't jump when each row resolves independently
        this._insertSkeletonRows(batch);

        // Move the sentinel below the newly inserted skeletons so the observer
        // fires at the correct position for the NEXT batch
        const sentinel = this.$('#home-rows-sentinel');
        const container = this.$('#home-rows');
        if (sentinel && container) {
            container.appendChild(sentinel);
        }

        // Track rendered rows for autofocus
        let firstRenderedDescId = null;
        let renderedCount = 0;

        // Progressive frame-by-frame rendering:
        // Spreads DOM element creation and VirtualCardRow instantiation across animation frames
        for (const descriptor of batch) {
            if (!this._isMounted) break;
            try {
                const rendered = await this._loadAndRenderRow(descriptor);
                if (rendered) {
                    renderedCount++;
                    if (!firstRenderedDescId) firstRenderedDescId = descriptor.id;
                }

                // Yield to the browser between row renders
                await new Promise((resolve) => requestAnimationFrame(resolve));
            } catch (err) {
                log.warn(`Deferred row "${descriptor.id}" failed`, err);
            }
        }

        // Re-check if a boundary Down press arrived mid-flight while this batch was mounting.
        // Captures any late D-pad trigger that occurred while earlier rows in this batch were awaiting.
        if (this._autoFocusOnLoad) {
            shouldAutoFocus = true;
            this._autoFocusOnLoad = false;
        }

        // If this batch was triggered by a user boundary press and all descriptors in the batch
        // were empty (e.g. 0-item plugin rows or empty libraries), automatically continue
        // consuming subsequent descriptors until at least 1 non-empty row renders or queue empties.
        while (
            shouldAutoFocus &&
            renderedCount === 0 &&
            this._isMounted &&
            this._nextDeferredDescIndex < this._deferredDescriptors.length
        ) {
            const nextDesc = this._deferredDescriptors[this._nextDeferredDescIndex++];
            this._insertSkeletonRows([nextDesc]);
            if (sentinel && container) {
                container.appendChild(sentinel);
            }
            try {
                const rendered = await this._loadAndRenderRow(nextDesc);
                if (rendered) {
                    renderedCount++;
                    if (!firstRenderedDescId) firstRenderedDescId = nextDesc.id;
                }
                await new Promise((resolve) => requestAnimationFrame(resolve));
            } catch (err) {
                log.warn(`Follow-up deferred row "${nextDesc.id}" failed`, err);
            }
        }

        // Clear sentinel loading state now that mounting is complete
        this._setSentinelLoading(false);

        if (!this._isMounted) {
            this._isDeferredLoading = false;
            return;
        }

        // Move D-pad focus to the first newly rendered row
        // Do NOT autofocus if a modal focus trap (e.g. ExitDialog) is open
        if (shouldAutoFocus && firstRenderedDescId && !focusManager.isTrapped()) {
            const entry = this._rowRegistry.get(firstRenderedDescId);
            if (entry && entry.sectionEl) {
                const rowId = firstRenderedDescId;
                this.setActiveSection(`home-row-${rowId}`);
                const firstCard = entry.sectionEl.querySelector('.media-card');
                if (firstCard) {
                    focusManager.focusElement(firstCard);
                }
            }
        }

        this._isDeferredLoading = false;
        this._lastDeferredBatchAt = Date.now();

        // If there are still rows left, schedule the next idle row prefetch
        // and keep asynchronous network prefetching replenished ahead of navigation
        if (this._nextDeferredDescIndex < this._deferredDescriptors.length) {
            this._scheduleDeferredBatchFollowup();
            this._scheduleDeferredNetworkPrefetch(200);
        } else {
            // All deferred rows are loaded — queue cache serialization and scroll-cache
            // prewarming ONCE here behind an idle task instead of running them after
            // intermediate batches. Finalize readiness immediately.
            this._scheduleDeferredBatchCacheRefresh();
            this.restoreScrollFocusWhenReady();
            this.markReady();
        }
    }

    /**
     * Queues a deduplicated idle task that prewarms the ScrollController offset
     * cache and serializes the page cache for back-navigation.
     *
     * Both operations walk every rendered row and are far too expensive to run
     * synchronously inside `_loadNextDeferredBatch()` while the user is holding
     * Down at the bottom of the page.
     *
     * @private
     */
    _scheduleDeferredBatchCacheRefresh() {
        if (this._deferredCacheTask) return; // one pending task covers all batches

        this._deferredCacheTask = idleGate.runWhenIdle(
            () => {
                this._deferredCacheTask = null;
                if (!this._isMounted) return;

                // Re-defer if a scroll animation resumed right as the idle callback fired
                if (scrollController && scrollController.isAnimating) {
                    this._scheduleDeferredBatchCacheRefresh();
                    return;
                }

                this._prewarmScrollCache();

                if (!this._wasPageCached) {
                    this._savePageCache();
                }
            },
            2000,
            0 // unbounded: wait for a genuinely quiet UI
        );
    }

    /**
     * Sets up the IntersectionObserver on #home-rows-sentinel.
     * Triggers _loadNextDeferredBatch() as the user scrolls near the bottom
     * of the last rendered P2 batch. Mirrors DiscoverPage._setupScrollObserver().
     * @private
     */
    _setupHomeScrollObserver() {
        const sentinel = this.$('#home-rows-sentinel');
        if (!sentinel || typeof IntersectionObserver === 'undefined') return;

        // Disconnect any previously-attached observer before creating a new one
        if (this._homeSentinelObserver) {
            this._homeSentinelObserver.disconnect();
        }

        // rootMargin '1200px 0px' triggers loading 3 full row heights before the sentinel
        // enters the viewport, giving ample lookahead before the user scrolls near the bottom.
        this._homeSentinelObserver = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                if (
                    entry &&
                    entry.isIntersecting &&
                    !this._isDeferredLoading &&
                    this._nextDeferredDescIndex < this._deferredDescriptors.length
                ) {
                    this._loadNextDeferredBatch(false);
                }
            },
            { rootMargin: '1200px 0px', threshold: 0.01 }
        );

        this._homeSentinelObserver.observe(sentinel);
        log.debug('Home scroll sentinel observer attached');
    }

    /**
     * Schedules a low-priority idle background prefetch.
     * Silently loads deferred rows in small batches so content is ready
     * before the user scrolls or navigates down to it.
     *
     * @param {number} [delay=350] - Quiet threshold in ms before triggering prefetch
     * @private
     */
    _scheduleHomeIdlePrefetch(delay = 350) {
        if (this._homeIdlePrefetchTask) {
            idleGate.cancel(this._homeIdlePrefetchTask);
            this._homeIdlePrefetchTask = null;
        }
        if (this._homeIdlePrefetchTimer) {
            clearTimeout(this._homeIdlePrefetchTimer);
            this._homeIdlePrefetchTimer = null;
        }

        this._homeIdlePrefetchTask = idleGate.runWhenIdle(
            () => {
                this._homeIdlePrefetchTask = null;
                if (this._isMounted && this._nextDeferredDescIndex < this._deferredDescriptors.length) {
                    log.debug('Home idle prefetch triggered');
                    this._loadNextDeferredBatch(false);
                }
            },
            delay,
            0 // unbounded: wait for genuine idleness so D-pad scrolling is never disturbed
        );
    }

    /**
     * Schedules the next deferred batch after a minimum real-time gap.
     * Enforces a 150ms spacing between batch renders to yield frames to the compositor.
     *
     * @private
     */
    _scheduleDeferredBatchFollowup() {
        if (this._homeIdlePrefetchTimer) {
            clearTimeout(this._homeIdlePrefetchTimer);
            this._homeIdlePrefetchTimer = null;
        }

        const elapsed = Date.now() - (this._lastDeferredBatchAt || 0);
        const wait = DEFERRED_BATCH_MIN_SPACING_MS - elapsed;

        const registerNext = () => {
            this._homeIdlePrefetchTimer = null;
            if (!this._isMounted) return;
            // Schedule the next idle prefetch with snappy 350ms threshold
            this._scheduleHomeIdlePrefetch(350);
        };

        if (wait > 0) {
            // Hold the task back until the previous batch has fully settled
            log.debug(`Deferring next home batch by ${Math.round(wait)}ms`);
            this._homeIdlePrefetchTimer = setTimeout(registerNext, wait);
        } else {
            registerNext();
        }
    }

    /**
     * Proactively prefetches media data over the network for upcoming deferred descriptors
     * without blocking the UI thread or touching the DOM.
     *
     * Staggers HTTP calls by 150ms to keep connection pools balanced while ensuring items
     * are already in memory before the user scrolls down.
     *
     * @param {number} [delay=300] - Initial delay before starting prefetch
     * @private
     */
    _scheduleDeferredNetworkPrefetch(delay = 300) {
        if (this._networkPrefetchTimer) {
            clearTimeout(this._networkPrefetchTimer);
            this._networkPrefetchTimer = null;
        }

        this._networkPrefetchTimer = setTimeout(() => {
            this._networkPrefetchTimer = null;
            if (!this._isMounted || this._nextDeferredDescIndex >= this._deferredDescriptors.length) {
                return;
            }

            // Cancel any pending staggered timers from a previous round
            if (this._networkPrefetchStaggerTimers && this._networkPrefetchStaggerTimers.length > 0) {
                for (let i = 0; i < this._networkPrefetchStaggerTimers.length; i++) {
                    clearTimeout(this._networkPrefetchStaggerTimers[i]);
                }
                this._networkPrefetchStaggerTimers = [];
            }

            const start = this._nextDeferredDescIndex;
            const count = Math.min(4, this._deferredDescriptors.length - start);
            const lookahead = this._deferredDescriptors.slice(start, start + count);

            lookahead.forEach((descriptor, idx) => {
                const timer = setTimeout(() => {
                    if (this._isMounted) {
                        this._prefetchRow(descriptor);
                    }
                }, idx * 150);

                if (this._networkPrefetchStaggerTimers) {
                    this._networkPrefetchStaggerTimers.push(timer);
                }
            });
        }, delay);
    }

    /**
     * Displays or clears a loading indicator at the bottom scroll sentinel.
     * Provides visual feedback when user navigates to the bottom boundary.
     *
     * @param {boolean} loading - Whether to show the loading indicator
     * @private
     */
    _setSentinelLoading(loading) {
        const sentinel = this.$('#home-rows-sentinel');
        if (!sentinel) return;

        if (loading) {
            sentinel.innerHTML =
                '<div class="home-sentinel-loader" style="display:flex;align-items:center;justify-content:center;padding:20px 0;width:100%;">' +
                '<div class="loading-spinner-small"></div>' +
                '</div>';
        } else {
            sentinel.innerHTML = '';
        }
    }

    /**
     * Handles boundary D-pad Down navigation when the user is on the last visible row.
     * If a batch is already loading, sets the _autoFocusOnLoad flag so focus advances
     * immediately upon mount. If idle, kicks off the next batch with autofocus.
     *
     * @private
     */
    _handleBoundaryLeaveDown() {
        if (this._nextDeferredDescIndex >= this._deferredDescriptors.length) {
            return;
        }

        // Set autofocus flag and surface visual feedback
        this._autoFocusOnLoad = true;
        this._setSentinelLoading(true);

        if (!this._isDeferredLoading) {
            this._loadNextDeferredBatch(true);
        }
    }

    /**
     * Replaces a skeleton placeholder with a fully functional VirtualCardRow section.
     *
     * Mutates the DOM in the most minimal way possible:
     * - Finds the existing skeleton `<section>` by `data-row-id`
     * - Rebuilds its interior (title + VirtualCardRow track)
     * - Registers a FocusManager section for the new row
     * - Tracks the VirtualCardRow in `_virtualRows` and `_rowRegistry`
     *
     * @param {RowDescriptor} descriptor
     * @param {Array} items - Fetched media items
     */
    _renderRow(descriptor, items) {
        if (typeof markPerfOperation === 'function') markPerfOperation('HomePage._renderRow');
        const container = this.$('#home-rows');
        if (!container) return;

        // Find the placeholder element for this descriptor, preferring unrendered skeleton
        let sectionEl = container.querySelector(`.media-row--skeleton[data-row-id="${descriptor.id}"]`);
        if (!sectionEl) {
            sectionEl = container.querySelector(`[data-row-id="${descriptor.id}"]`);
        }
        if (!sectionEl) {
            log.warn(`No placeholder found for row "${descriptor.id}" — skipping render`);
            return;
        }

        // Clean up any extraneous duplicate skeleton elements with this row ID
        const allMatching = Array.from(container.querySelectorAll(`[data-row-id="${descriptor.id}"]`));
        if (allMatching.length > 1) {
            allMatching.forEach((el) => {
                if (el !== sectionEl && el.classList.contains('media-row--skeleton')) {
                    el.remove();
                }
            });
        }

        const isLandscape = descriptor.layout === 'landscape';
        const isLibrary = descriptor.id === 'my-media';
        const hideLibraryLabels = storage.getItem('pref:hideLibraryLabels') === 'true';
        const thumbMode = storage.getItem('pref:libraryThumbMode') || 'off';
        const isDynamicThumbMode = thumbMode !== 'off';
        const shouldHideLabels = isLibrary && (hideLibraryLabels || isDynamicThumbMode);

        // Assign the final row index based on DOM order (used for focus linking)
        // We read the position NOW because the skeleton is already in the DOM in
        // the correct final order, so the index is stable.
        const allSections = Array.from(container.querySelectorAll('section[data-row-id]'));
        const rowIndex = allSections.indexOf(sectionEl);

        // ── Update the section element in-place ───────────────────────────────
        // Update class list: remove skeleton state, keep label-hiding modifier
        sectionEl.className = `media-row${shouldHideLabels ? ' library-no-labels' : ''}`;
        sectionEl.setAttribute('data-row-index', rowIndex);

        // Replace interior with real structure (title + VirtualCardRow scaffold)
        sectionEl.innerHTML = `
            <h2 class="row-title">${descriptor.title}</h2>
            <div class="row-items" id="row-items-${descriptor.id}">
                <div class="row-items-track"></div>
            </div>
        `;

        // ── Instantiate VirtualCardRow ────────────────────────────────────────
        const trackEl = sectionEl.querySelector('.row-items-track');

        const cardType = descriptor.cardType || 'poster';
        const rowItemsEl = sectionEl.querySelector('.row-items');
        const rowWidth = rowItemsEl ? rowItemsEl.clientWidth : 0;
        const { visibleCount, initialWindow } = this._computeRowSizing(isLandscape, cardType, rowWidth);

        const virtualRow = new VirtualCardRow(trackEl, items, {
            isLandscape,
            cardType,
            hideLabels: shouldHideLabels,
            visibleCount,
            initialWindow,
            focusSectionId: `home-row-${descriptor.id}`,
            // Card render function — delegates to CardRenderer via Page._renderMediaCard
            renderCard: (item) =>
                this._renderMediaCard(
                    item,
                    isLandscape,
                    descriptor.cardType || descriptor.contextType || 'poster',
                    descriptor.contextType
                )
        });

        // ── Register FocusManager section for this row ────────────────────────
        // We register on .row-items (not .media-row) to get CSS containment benefits.
        // Note: leaveUp and leaveDown start as null and are patched by
        // _relinkAdjacentSections() after each row renders, so that progressively
        // appearing rows always have correct D-pad navigation links.
        const itemsContainer = sectionEl.querySelector('.row-items');

        this.registerFocusSection(`home-row-${descriptor.id}`, itemsContainer, {
            orientation: 'horizontal',
            leaveUp: null, // Patched post-render by _relinkAdjacentSections()
            leaveDown: null, // Patched post-render by _relinkAdjacentSections()
            leaveLeft: 'sidebar',

            // Handle horizontal navigation within the virtual row
            onMove: (direction, currentElement) => {
                if (!currentElement || currentElement.dataset.virtualIndex === undefined) {
                    return false; // Let spatial nav take over
                }
                const idx = parseInt(currentElement.dataset.virtualIndex, 10);
                const nextNode = virtualRow.handleMove(direction, idx);
                if (nextNode) {
                    focusManager.focusElement(nextNode);
                    return true;
                }
                return false;
            },

            // Restore last-focused position in this row when entering from another row
            onEnter: (fromElement, options) => {
                if (fromElement && options && (options.direction === 'up' || options.direction === 'down')) {
                    // Return the remembered card index, mounting it if needed
                    const existingNode = virtualRow.domNodes.get(virtualRow.currentIndex);
                    if (existingNode && existingNode.isConnected) {
                        return existingNode;
                    }
                    // Node was evicted (user had scrolled far); remount and return it
                    virtualRow._updateWindow(virtualRow.currentIndex);
                    return virtualRow.domNodes.get(virtualRow.currentIndex);
                }
                return null;
            },

            // Restore specific virtual index (used by back-navigation state)
            onRestoreIndex: (index) => virtualRow.focusByIndex(index)
        });

        // ── Transfer focus that landed on this row's skeleton ─────────────────
        // If the D-pad hopped into the skeleton placeholder while data was still
        // loading, its focus element was just destroyed by the innerHTML swap
        // above. Restore focus onto the real card at the remembered skeleton
        // position so the cursor neither freezes nor jumps to the row start.
        const prevFocused = focusManager.getFocused();
        const activeSection = focusManager.getActiveSection();
        if (activeSection === `home-row-${descriptor.id}` && (!prevFocused || !document.contains(prevFocused))) {
            const skeletonIndex = parseInt(
                (prevFocused && prevFocused.dataset && prevFocused.dataset.skeletonIndex) || '0',
                10
            );
            const focusNode = virtualRow.focusByIndex(isNaN(skeletonIndex) ? 0 : skeletonIndex);
            if (focusNode) {
                focusManager.focusElement(focusNode, { instantScroll: true });
            }
        }

        // ── Track row state ───────────────────────────────────────────────────
        this._rowRegistry.set(descriptor.id, { descriptor, sectionEl, virtualRow });
        this._virtualRows.push(virtualRow); // Ordered list for offset cache pre-warming

        // Start lazy loader for any images in this newly added row
        lazyLoader.observe(sectionEl);

        // ── Patch D-pad Up/Down links for this row and its neighbours ─────────
        // Since rows render progressively, we re-link surrounding sections after
        // each row appears so navigation is always correct and up-to-date.
        this._relinkAdjacentSections(container, sectionEl, descriptor.id);

        // ── First row focus initialization ────────────────────────────────────
        // The very first row to finish rendering should receive focus
        // (unless we're restoring a back-navigation state).
        this._renderedRowCount++;
        this._checkFocusRestoration(descriptor.id, true);

        log.debug(`Row "${descriptor.id}" rendered at index ${rowIndex} (${items.length} items)`);
    }

    // =========================================================================
    // Focus Initialization (called after first row renders)
    // =========================================================================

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
    }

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
    }

    // =========================================================================
    // Delegated Event Listeners
    // =========================================================================

    /** Open actions only for real library items, never synthetic discovery cards or library links. */
    async _openCardActions(event) {
        const card = event.target.closest('.media-row .media-card');
        const itemId = card?.dataset.itemId;
        if (!itemId || card.dataset.contextType === 'library' || isHssPseudoId(itemId)) return;
        const rowId = card.closest('section[data-row-id]')?.dataset.rowId;
        const item = this._rowRegistry.get(rowId)?.virtualRow?.items.find((entry) => entry?.Id === itemId);
        const excluded = [
            'Person', 'Artist', 'MusicArtist', 'AlbumArtist', 'CollectionFolder', 'UserView', 'Folder', 'Genre',
            'Studio', 'Year'
        ];
        if (!item || excluded.includes(item.Type)) return;

        // Claim synchronously so keyup cannot navigate while the dialog chunk loads.
        event.preventDefault();
        event.stopPropagation();
        if (this._openingActions || this._actionDialog?.el || this._suspended) return;
        this._openingActions = true;
        focusManager.focusElement(card);
        try {
            const { default: MediaActionDialog } = await import('../components/MediaActionDialog.js');
            if (
                !this._isMounted ||
                this._suspended ||
                !document.contains(card) ||
                card.dataset.itemId !== itemId ||
                focusManager.getFocused() !== card
            ) return;
            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                state.set('home:lastFocusedItem', { itemId, rowId });
            }
            const refresh = () => {
                if (!this._isMounted || this._suspended) return;
                return this._applyPendingItemChanges(null, new Set([itemId]), false, true)
                    .catch((err) => log.warn('Failed to refresh Home after media edit', err));
            };
            this._actionDialog = new MediaActionDialog(this, item, {
                reconcile: (full) => this._reconcileItemPlaybackState(full),
                onRefresh: refresh,
                onScan: refresh,
                onDelete: refresh,
                onUserData: (changed) => {
                    const changes = new Map([[itemId, { userData: changed.UserData, seriesId: changed.SeriesId }]]);
                    const parents = ['Series', 'Season'].includes(changed.Type) ? new Set([itemId]) : null;
                    return this._applyPendingItemChanges(changes, parents, false, false);
                }
            });
            this._actionDialog.mount(document.body);
        } catch (err) {
            log.error('Could not open media actions', err);
            eventBus.emit('notify', { text: i18n.t('LabelFailed'), type: 'error' });
        } finally {
            this._openingActions = false;
        }
    }

    /** Delegate to the stable container so newly mounted and recycled cards work too. */
    _attachDelegatedListeners() {
        const container = this.$('#home-rows');
        if (!container) return;

        const openActions = (event) => this._openCardActions(event);
        container.addEventListener('card:longpress', openActions);
        container.addEventListener('contextmenu', openActions);

        // TV cursors (including the Magic Remote) bypass the web/Android
        // pointer scrollers and send mouse events instead of a D-pad press.
        if (platformInfo.isWebOS || platformInfo.isTizen) {
            let timer;
            const cancel = () => clearTimeout(timer);
            container.addEventListener('mousedown', (e) => {
                cancel();
                const card = e.target.closest('.media-card');
                if (e.button !== 0 || !card) return;
                const itemId = card.dataset.itemId;
                timer = setTimeout(() => {
                    if (!this._isMounted || this._suspended || card.dataset.itemId !== itemId) return;
                    card.dispatchEvent(new CustomEvent('card:longpress', {
                        bubbles: true, cancelable: true, detail: { card, itemId, pointerType: 'mouse' }
                    }));
                }, 500);
            });
            container.addEventListener('mouseup', cancel);
            container.addEventListener('mouseout', (e) => {
                const card = e.target.closest('.media-card');
                if (card && !card.contains(e.relatedTarget)) cancel();
            });
            this._subscriptions.push(cancel);
        }
        let lastActivateTime = 0;

        const handleActivate = (e) => {
            if (this._openingActions || this._actionDialog?.el) return;
            const card = e.target.closest('.media-card');
            if (!card?.dataset?.itemId) return;

            const now = Date.now();
            // Debounce to prevent double-navigation on hardware that fires both events
            if (now - lastActivateTime < 400) return;
            lastActivateTime = now;

            // Stop propagation to avoid bubbling to unwanted handlers
            e.stopPropagation();

            // Save focused item + its row ID for exact focus restoration on back-nav
            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                const sectionEl = card.closest('section[data-row-id]');
                const rowId = sectionEl ? sectionEl.getAttribute('data-row-id') : null;

                state.set('home:lastFocusedItem', {
                    itemId: card.dataset.itemId,
                    rowId
                });
            }

            // Home Screen Sections Discover / Upcoming cards are not library items
            if (isHssPseudoId(card.dataset.itemId)) {
                this._activateHssCard(card);
                return;
            }

            // Navigate based on context type
            const ctxType = card.dataset.contextType;
            if (ctxType === 'library') {
                if (card.dataset.collectionType === 'livetv') {
                    router.navigate('/livetv');
                } else {
                    router.navigate(`/library/${card.dataset.itemId}`);
                }
            } else {
                const itemType = card.dataset.type;
                if (
                    itemType === 'Person' ||
                    itemType === 'MusicArtist' ||
                    itemType === 'Artist' ||
                    itemType === 'AlbumArtist'
                ) {
                    router.navigate(`/person/${card.dataset.itemId}`);
                } else if (itemType === 'Season' && card.dataset.seriesId) {
                    router.navigate(`/details/${card.dataset.seriesId}`);
                } else {
                    router.navigate(`/details/${card.dataset.itemId}`);
                }
            }
        };

        // Activate on click only (not mousedown) so drag-scrolling and long-press
        // hold gestures on media cards can resolve before navigation fires.
        container.addEventListener('click', handleActivate);

        // ── FocusIn → Sync VirtualCardRow index & lookahead prefetch ──────────
        // When focus jumps to a card via SpatialNavigator (bypassing onMove),
        // we must sync the VirtualCardRow's internal currentIndex to match.
        // We also check if the user is nearing the bottom of loaded rows so we
        // can mount the next deferred row in advance before they reach it.
        container.addEventListener('focusin', (e) => {
            if (!e.target.classList.contains('media-card')) return;

            const sectionEl = e.target.closest('section[data-row-id]');
            if (!sectionEl) return;

            const rowId = sectionEl.getAttribute('data-row-id');
            const rowEntry = this._rowRegistry.get(rowId);
            if (rowEntry) {
                rowEntry.virtualRow.syncIndexFromNode(e.target);
            }

            // Proactive lookahead: mount the next row early before user presses Down
            this._checkNearbyRowPrefetch(sectionEl);
        });

        // ── Remote Play key → play the focused card directly ─────────────────
        // Mirrors the official Jellyfin app: pressing the dedicated Play (or
        // Play/Pause) key on a focused show/episode card starts playback without
        // first opening its details page. Both events are bound because remotes
        // expose either a discrete Play key (key:play) or a combined toggle
        // (key:playPause). Page._subscriptions auto-unbinds these on destroy.
        this.on('key:play', () => this._playFocusedCard());
        this.on('key:playPause', () => this._playFocusedCard());
    }

    /**
     * Proactive lookahead prefetch: triggers loading of the next deferred row
     * whenever the user focuses a row within 2 rows of the last rendered section.
     * This ensures the row below is always mounted and ready before navigation occurs.
     *
     * @param {HTMLElement} sectionEl
     * @private
     */
    _checkNearbyRowPrefetch(sectionEl) {
        if (this._isDeferredLoading || this._nextDeferredDescIndex >= this._deferredDescriptors.length) {
            return;
        }

        const container = this.$('#home-rows');
        if (!container) return;

        const liveSections = Array.from(container.querySelectorAll('section[data-row-id]:not(.media-row--skeleton)'));
        const currentIndex = liveSections.indexOf(sectionEl);
        if (currentIndex === -1) return;

        // If the focused section is near the bottom (within 2 rows of the end),
        // proactively mount the next deferred row in the background ahead of time.
        if (currentIndex >= liveSections.length - 2) {
            this._loadNextDeferredBatch(false);
        }
    }

    /**
     * Launch playback of the currently focused media card (remote Play key).
     * Skips cards that aren't directly playable (library folders, people).
     */
    _playFocusedCard() {
        const card = this.$('.media-card.focused');
        if (!card?.dataset?.itemId) {
            log.debug('Play key pressed but no focused media card');
            return;
        }

        const { itemId, type, contextType } = card.dataset;

        // Library/collection cards open a library view; people open a person
        // page — neither is directly playable, so let the Play key fall through.
        if (contextType === 'library') return;
        if (['Person', 'MusicArtist', 'Artist', 'AlbumArtist'].includes(type)) return;
        // Home Screen Sections Discover / Upcoming cards have no playable item
        if (isHssPseudoId(itemId)) return;

        // Persist focus for back-nav restoration, mirroring handleActivate().
        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
            const sectionEl = card.closest('section[data-row-id]');
            state.set('home:lastFocusedItem', {
                itemId,
                rowId: sectionEl ? sectionEl.getAttribute('data-row-id') : null
            });
        }

        log.info(`Play key: quick-playing focused card ${itemId} (${type || 'unknown'})`);
        quickPlayItem(itemId);
    }

    // =========================================================================
    // Focus Section Linking Helpers
    // =========================================================================

    /**
     * Patches the leaveUp/leaveDown FocusManager links for a newly rendered row
     * and its immediate neighbours.
     *
     * Because rows appear progressively, a previously-rendered row may not yet
     * know about its new neighbour below it. This method fixes that by:
     *   1. Setting leaveUp/leaveDown for the new row itself.
     *   2. Updating the leaveDown of the row ABOVE the new row to point at it.
     *   3. Updating the leaveUp of the row BELOW the new row to point at it.
     *
     * Only operates on sections that exist in the FocusManager registry
     * (i.e. live rows, not skeleton placeholders).
     *
     * @param {HTMLElement} container - The #home-rows container
     * @param {HTMLElement} sectionEl - The section element of the new row
     * @param {string} rowId - The descriptor.id of the new row
     */
    _relinkAdjacentSections(container, sectionEl, rowId) {
        // Collect only fully-rendered sections (not skeletons) in DOM order
        const liveSections = Array.from(container.querySelectorAll('section[data-row-id]:not(.media-row--skeleton)'));

        // Chain of ALL visible rows INCLUDING loading skeleton placeholders.
        // Skeletons are real navigation targets now: the D-pad hops into them
        // instantly while their data loads, so the Up/Down chain must link
        // through them too.
        const chainSections = Array.from(container.querySelectorAll('section[data-row-id]'));

        // Helper to get the section ID string for FocusManager
        const sId = (el) => (el ? `home-row-${el.getAttribute('data-row-id')}` : null);

        const idx = chainSections.indexOf(sectionEl);
        if (idx === -1) return;

        // ── Sweep the whole visible chain ─────────────────────────────────────
        // Rows appear progressively and in batches, so relinking only the
        // immediate neighbours of one row leaves silent gaps further down
        // (batch skeletons). A sweep keeps every registered section connected.
        const hasDeferredRows = this._nextDeferredDescIndex < this._deferredDescriptors.length;
        for (let i = 0; i < chainSections.length; i++) {
            const chainId = chainSections[i].getAttribute('data-row-id');
            const config = focusManager.getSectionConfig(`home-row-${chainId}`);
            if (!config) continue;

            const prevEl = i > 0 ? chainSections[i - 1] : null;
            const nextEl = i < chainSections.length - 1 ? chainSections[i + 1] : null;

            config.leaveUp = prevEl ? sId(prevEl) : null;

            if (nextEl) {
                config.leaveDown = sId(nextEl);
            } else if (hasDeferredRows) {
                // Last visible row but the deferred queue still has content —
                // hook Down to trigger boundary loading and auto-focus the next batch.
                config.leaveDown = () => {
                    this._handleBoundaryLeaveDown();
                    return false; // Tell FocusManager we handled navigation ourselves
                };
            } else {
                // All deferred rows exhausted — no more to load
                config.leaveDown = null;
            }
        }

        // =====================================================================
        // Bidirectional Section Linking: Top Content Row ↔ Hero Carousel
        // =====================================================================
        // vertical transitions between the hero carousel and content rows must never be severed.
        // Even if the row just rendered is not at idx 0 (e.g. out-of-order network
        // completion or prior row removal), we inspect liveSections[0] to guarantee
        // that the true topmost content row's leaveUp and the hero's leaveDown
        // always reference each other correctly.
        // =====================================================================
        const topRow = liveSections[0];
        if (topRow) {
            const topRowId = topRow.getAttribute('data-row-id');
            const topRowConfig = focusManager.getSectionConfig(`home-row-${topRowId}`);
            const hasHero = layoutManager.isHeroCarouselEnabled() && focusManager.getSectionConfig('home-hero');

            // Wire the topmost row to navigate Up into the hero section
            if (topRowConfig) {
                topRowConfig.leaveUp = hasHero ? 'home-hero' : null;
            }

            // Wire the hero carousel to navigate Down into this topmost row
            if (hasHero) {
                const heroConfig = focusManager.getSectionConfig('home-hero');
                if (heroConfig) {
                    heroConfig.leaveDown = `home-row-${topRowId}`;
                }
            }
        }
    }

    /**
     * Resolves the FocusManager section name for the topmost live content row.
     * Dynamic fallback used for home-hero leaveDown and bidirectional navigation.
     * @private
     * @returns {string|null}
     */
    _getFirstLiveRowSectionName() {
        // Container element holding all progressive homepage rows
        const container = this.$('#home-rows') || document.getElementById('home-rows');
        if (!container) return null;

        // Prioritize the first live, non-skeleton content row
        const firstLive = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
        if (firstLive) {
            const rowId = firstLive.getAttribute('data-row-id');
            const sName = `home-row-${rowId}`;
            if (focusManager.getSectionConfig(sName)) return sName;
        }

        // Fallback: search all section elements with data-row-id in DOM order
        const allSections = container.querySelectorAll('section[data-row-id]');
        for (let i = 0; i < allSections.length; i++) {
            const rowId = allSections[i].getAttribute('data-row-id');
            const sName = `home-row-${rowId}`;
            if (focusManager.getSectionConfig(sName)) return sName;
        }

        return null;
    }

    /**
     * Inserts a static placeholder inside the hero carousel container while
     * carousel data loads. Keeps the hero area sized correctly — no animated
     * shimmer, just dark rectangles that prevent layout shift.
     * @private
     */
    _insertHeroSkeleton() {
        const placeholder = this.$('#home-hero-placeholder');
        if (!placeholder) return;

        // Fallback to high-performance immersive style by default for fluid TV navigation
        const carouselStyle = storage.getItem('pref:heroCarouselStyle') || 'immersive-performance';
        const isCompact = storage.getItem('pref:heroCarouselCompact') !== 'false';

        placeholder.className = '';
        placeholder.classList.add(`style-${carouselStyle}`);
        if (isCompact) {
            placeholder.classList.add('style-compact');
        }

        // -------------------------------------------------------------------------
        // Safe Theme Color Retrieval for Legacy Environments
        // -------------------------------------------------------------------------
        // On ultra-legacy webviews (such as Tizen 3.0 or legacy WebOS WebKit engines),
        // CSSStyleDeclaration.getPropertyValue() returns null when custom CSS properties
        // are not natively resolved or prior to polyfill injection. Calling .trim()
        // directly on null triggers a fatal startup exception:
        // "ERR: Cannot read property 'trim' of null".
        // -------------------------------------------------------------------------
        const rawPrimaryRgb = getComputedStyle(document.documentElement).getPropertyValue('--jf-primary-btn-color-rgb');
        const primaryRgb = (rawPrimaryRgb ? rawPrimaryRgb.trim() : '') || '255, 255, 255';

        placeholder.innerHTML = `
            <div id="hero-carousel-container" 
                 class="hero-carousel-container ${carouselStyle} ${isCompact ? 'compact' : ''} skeleton focusable" 
                 data-focus-class="hero-focused"
                 tabindex="0">
                <div class="hero-carousel">
                    <div class="hero-carousel-track">
                        <div class="hero-item active">
                            <div class="hero-backdrop" style="background: rgba(${primaryRgb}, 0.6);"></div>
                            <div class="hero-content">
                                <div class="hero-logo-skeleton" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                                <div class="hero-meta-row-skeleton" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                                <div class="hero-description-skeleton" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                                <div class="hero-description-skeleton-2" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        focusManager.register('home-hero', placeholder, {
            orientation: 'horizontal',
            selector: '#hero-carousel-container',
            defaultFocusSelector: '#hero-carousel-container',
            leaveDown: () => this._getFirstLiveRowSectionName(),
            leaveLeft: 'sidebar'
        });
    }

    /**
     * Loads items for the hero carousel and initializes the component.
     * Picks 5 random items from the user's libraries.
     */
    async _loadHeroCarousel() {
        try {
            log.info('Loading Hero Carousel items...');
            const heroCount = storage.getItem('pref:heroCarouselCount');
            const limit = heroCount ? parseInt(heroCount, 10) : 5;

            // =================================================================
            // HERO CAROUSEL DATA FILTERS RESOLUTION
            // =================================================================
            // Check if the user has enabled the "Ignore Watched Content" preference.
            // The Jellyfin 'IsUnplayed' server-side filter works for Movies but not
            // for Series (where play state is tracked per-episode). When the filter
            // is active we make separate requests: Movies with the server-side
            // 'IsUnplayed' filter, and Series fetched normally then filtered
            // client-side by checking UserData.Played.
            const ignoreWatched = storage.getItem('pref:heroCarouselIgnoreWatched') === 'true';
            const fields =
                'Overview,ImageTags,ProductionYear,RunTimeTicks,OfficialRating,CommunityRating,ParentLogoImageTag,ParentLogoItemId,SeriesId,ProviderIds,MediaSourceCount';
            const imageTypes = 'Primary,Backdrop,Logo';

            let items = [];

            // Try single-pass fetch via Litefin Plugin endpoint
            const pluginHero = await api.getHomeHero({ limit, ignoreWatched });

            // Validate that the plugin response is non-empty and does not contain invalid zero IDs
            // If the server-side plugin returns Id: "0", fall back immediately to native item queries.
            const hasInvalidIds = pluginHero?.Items?.some((item) => !item.Id || item.Id === '0');
            if (pluginHero && Array.isArray(pluginHero.Items) && pluginHero.Items.length > 0 && !hasInvalidIds) {
                items = pluginHero.Items;
            } else if (ignoreWatched) {
                // Fallback: Fetch unplayed movies (IsUnplayed works correctly for Movies)
                const moviesResponse = await api.getItems({
                    SortBy: 'Random',
                    Recursive: true,
                    Limit: limit,
                    Fields: fields,
                    EnableImageTypes: imageTypes,
                    IncludeItemTypes: 'Movie',
                    Filters: 'HasBackdrop,IsUnplayed'
                });

                if (!this._isMounted) return;

                const movies = moviesResponse.Items || [];

                // Fetch series and filter client-side (IsUnplayed doesn't work for Series)
                const seriesResponse = await api.getItems({
                    SortBy: 'Random',
                    Recursive: true,
                    Limit: limit,
                    Fields: `${fields},UserData`,
                    EnableImageTypes: imageTypes,
                    IncludeItemTypes: 'Series',
                    Filters: 'HasBackdrop'
                });

                if (!this._isMounted) return;

                const series = (seriesResponse.Items || []).filter(
                    (item) => !item.UserData || item.UserData.Played !== true
                );

                // Combine and randomly pick 'limit' items
                const combined = [...movies, ...series];
                items = combined.sort(() => Math.random() - 0.5).slice(0, limit);
            } else {
                // Fallback: No filter — single fetch for both types
                const response = await api.getItems({
                    SortBy: 'Random',
                    Recursive: true,
                    Limit: limit,
                    Fields: fields,
                    EnableImageTypes: imageTypes,
                    IncludeItemTypes: 'Movie,Series',
                    Filters: 'HasBackdrop'
                });

                if (!this._isMounted) return;

                items = response.Items || [];
            }
            if (items.length === 0) {
                log.info('No hero items found, skipping carousel.');
                return;
            }

            // 1. Initialize the carousel component first so the active slide mounts immediately
            this._hero = new HeroCarousel({ items });

            // 2. Enrich with MDBList Metadata in the background. If plugins are already
            //    loaded, start staggered enrichment immediately; otherwise wait for ready.
            if (pluginManager.isReady) {
                this._enrichHeroItemsWithMdbList(items).catch((err) => log.warn('Hero MDBList enrichment error', err));
            } else {
                this._scheduleHeroMdbEnrichment(items);
            }

            const placeholder = this.$('#home-hero-placeholder');
            if (placeholder) {
                // Determine current carousel style and compact settings
                // Fallback to high-performance immersive style by default for fluid TV navigation.
                const carouselStyle = storage.getItem('pref:heroCarouselStyle') || 'immersive-performance';
                const isCompact = storage.getItem('pref:heroCarouselCompact') !== 'false';

                // Reset existing classes to prevent state leaking when settings change
                placeholder.className = '';

                // Apply style-specific and layout-specific classes to the wrapper
                placeholder.classList.add(`style-${carouselStyle}`);
                if (isCompact) {
                    placeholder.classList.add('style-compact');
                }

                // Render the hero carousel and initialize its event listeners
                placeholder.innerHTML = this._hero.render();
                this._hero.init(placeholder.firstElementChild);

                // Seamless focus re-establishment: if the hero was the active focus target,
                // re-establish focus on the newly rendered live carousel container.
                // Seamless focus re-establishment: if the hero was the active focus target,
                // re-establish focus on the newly rendered live carousel container.
                // When initial focus is configured for first-row, avoid claiming focus if
                // nothing is focused yet during early startup.
                const activeSec = focusManager.getActiveSection();
                const curFocused = focusManager.getFocused();
                const initialFocusPref = storage.getItem('pref:homeInitialFocus') || 'first-row';
                const shouldFocusHeroByDefault = initialFocusPref !== 'first-row';
                if (
                    activeSec === 'home-hero' ||
                    (shouldFocusHeroByDefault && (!curFocused || !document.contains(curFocused))) ||
                    placeholder.contains(curFocused)
                ) {
                    if (!focusManager.isTrapped()) {
                        this.setActiveSection('home-hero', false);
                        focusManager.focusElement(placeholder.firstElementChild, {
                            instantScroll: true,
                            skipScroll: true
                        });
                    }
                }

                // Relink the first rendered row and the hero carousel now that the hero has initialized
                const container = this.$('#home-rows');
                if (container) {
                    const firstRow =
                        container.querySelector('section[data-row-id]:not(.media-row--skeleton)') ||
                        container.querySelector('section[data-row-id]');
                    if (firstRow) {
                        const firstRowId = firstRow.getAttribute('data-row-id');
                        this._relinkAdjacentSections(container, firstRow, firstRowId);
                    }
                }
            }
        } catch (e) {
            log.error('Failed to load Hero Carousel', e);
        }
    }

    /**
     * Finds the registry entry for the row that contains a given card element.
     *
     * @param {HTMLElement} cardEl
     * @returns {{ descriptor: RowDescriptor, sectionEl: HTMLElement, virtualRow: VirtualCardRow }|null}
     */
    _getRowEntryForCard(cardEl) {
        const sectionEl = cardEl.closest('section[data-row-id]');
        if (!sectionEl) return null;
        const rowId = sectionEl.getAttribute('data-row-id');
        return this._rowRegistry.get(rowId) || null;
    }

    // =========================================================================
    // Home Screen Sections (server plugin)
    // =========================================================================

    /**
     * Returns the Home Screen Sections provider for this page instance.
     * @returns {Object}
     * @private
     */
    _getHssProvider() {
        if (!this._hssProvider) {
            this._hssProvider = createAppHomeScreenSectionsProvider();
        }
        return this._hssProvider;
    }

    /**
     * Loads the Home Screen Sections list when the feature is enabled.
     * Never rejects: any failure yields an empty list so Home renders as usual.
     * @returns {Promise<Array<Object>>}
     * @private
     */
    async _loadHomeScreenSections() {
        if (!isHomeScreenSectionsEnabled(storage)) return [];
        try {
            const sections = await this._getHssProvider().loadSections();
            saveSectionList(storage, sections);
            return sections;
        } catch (err) {
            log.warn('Home Screen Sections unavailable', err);
            return [];
        }
    }

    /**
     * Decides whether the Home Screen Sections list must be awaited before
     * hiding the splash screen, or whether it can settle in the background and
     * splice into the deferred row queue.
     *
     * We only block initial reveal when:
     *   - The saved focus target is an HSS row,
     *   - Fewer than EAGER_ROW_COUNT native rows exist (so HSS rows could fill
     *     the initial viewport), or
     *   - The user's saved layout places a visible HSS row inside the first
     *     EAGER_ROW_COUNT slots.
     *
     * @param {RowDescriptor[]} nativeDescriptors - Descriptors built without HSS
     * @param {Object|null} lastFocusedObj - Persisted home:lastFocusedItem entry
     * @returns {boolean}
     * @private
     */
    _needsHssBeforeSplash(nativeDescriptors, lastFocusedObj) {
        if (!isHomeScreenSectionsEnabled(storage)) return false;

        // Focus restoration targets an HSS row — await so it exists in time.
        if (lastFocusedObj && lastFocusedObj.rowId && isHssRowId(lastFocusedObj.rowId)) {
            return true;
        }

        // Not enough native rows to fill the initial screen — HSS may be above the fold.
        if (!Array.isArray(nativeDescriptors) || nativeDescriptors.length < EAGER_ROW_COUNT) {
            return true;
        }

        // Check whether the saved layout explicitly moved any visible HSS row into
        // the leading eager slots. Hidden rows never affect the initial viewport.
        const savedLayout = homeLayoutManager.getSavedLayout();
        if (Array.isArray(savedLayout) && savedLayout.length > 0) {
            const visibleSaved = savedLayout
                .filter((entry) => entry && !entry.hidden && entry.id)
                .sort((a, b) => (a.order || 0) - (b.order || 0));
            const topSlice = visibleSaved.slice(0, EAGER_ROW_COUNT);
            if (topSlice.some((entry) => isHssRowId(entry.id))) {
                return true;
            }
        }

        return false;
    }

    /**
     * Inserts Home Screen Sections rows that resolved after the initial Home
     * screen reveal into the unconsumed portion of `_deferredDescriptors`,
     * honoring the user's saved layout order and card overrides.
     *
     * @param {Array<Object>} sections - Resolved records from loadSections()
     * @private
     */
    _appendDeferredHssSections(sections) {
        if (!this._isMounted || !Array.isArray(sections) || sections.length === 0) return;

        // Persist the resolved section list so _getRowDescriptors() and the
        // next page cache snapshot both see the full set of rows.
        this._hssSections = sections;

        // Rebuild descriptors once so layout sorting, hidden filtering, and
        // Modern Posters / Force Expandable Posters overrides match eager loads.
        const fullDescriptors = this._getRowDescriptors();
        const knownIds = new Set(this._rowRegistry.keys());
        for (let i = 0; i < this._deferredDescriptors.length; i++) {
            knownIds.add(this._deferredDescriptors[i].id);
        }

        const newHssDescriptors = [];
        const fullOrder = new Map();
        for (let i = 0; i < fullDescriptors.length; i++) {
            const desc = fullDescriptors[i];
            fullOrder.set(desc.id, i);
            if (isHssRowId(desc.id) && !knownIds.has(desc.id)) {
                newHssDescriptors.push(desc);
            }
        }

        // All HSS sections were already queued or hidden in the layout editor.
        if (newHssDescriptors.length === 0) return;

        // Splice each new row into the unconsumed tail of _deferredDescriptors
        // so rows already being consumed or rendered never shift indices.
        for (let i = 0; i < newHssDescriptors.length; i++) {
            const desc = newHssDescriptors[i];
            const targetPos = fullOrder.get(desc.id);
            let insertAt = this._deferredDescriptors.length;

            for (let j = this._nextDeferredDescIndex; j < this._deferredDescriptors.length; j++) {
                const existingPos = fullOrder.get(this._deferredDescriptors[j].id);
                if (existingPos !== undefined && existingPos > targetPos) {
                    insertAt = j;
                    break;
                }
            }

            this._deferredDescriptors.splice(insertAt, 0, desc);
        }

        log.debug(`Appended ${newHssDescriptors.length} deferred Home Screen Sections row(s)`);

        // Ensure the scroll observer and background loaders wake up if the
        // native queue had already finished or started out empty.
        if (!this._homeSentinelObserver) {
            this._setupHomeScrollObserver();
        }
        if (!this._isDeferredLoading) {
            this._scheduleHomeIdlePrefetch(350);
            this._scheduleDeferredNetworkPrefetch(300);
        }
    }

    /**
     * Handles OK / click on a Home Screen Sections pseudo card. Discover cards
     * open the Seerr details page when Seerr is still available; Upcoming cards
     * are display-only. Neither case surfaces an error to the user.
     * @param {HTMLElement} card
     * @private
     */
    async _activateHssCard(card) {
        try {
            const entry = this._getRowEntryForCard(card);
            const items = (entry && entry.virtualRow && entry.virtualRow.items) || [];
            const item = items.find((i) => i && i.Id === card.dataset.itemId);
            const link = item && item._hssSeerr;
            if (!link) return;

            if (!(await isSeerrAvailable())) {
                log.info('Seerr is not available; ignoring Home Screen Sections Discover card');
                return;
            }
            if (!this._isMounted) return;
            router.navigate(`/seerr/${link.mediaType}/${link.tmdbId}`);
        } catch (err) {
            log.warn('Could not open Home Screen Sections card', err);
        }
    }

    // =========================================================================
    // Performance Helpers
    // =========================================================================

    /**
     * Groups an array of RowDescriptors by their `priority` value.
     * Returns a Map<number, RowDescriptor[]> in insertion order (already sorted).
     *
     * @param {RowDescriptor[]} descriptors - Pre-sorted by priority
     * @returns {Map<number, RowDescriptor[]>}
     */
    _groupByPriority(descriptors) {
        const groups = new Map();
        for (const descriptor of descriptors) {
            if (!groups.has(descriptor.priority)) {
                groups.set(descriptor.priority, []);
            }
            groups.get(descriptor.priority).push(descriptor);
        }
        return groups;
    }

    /**
     * Pre-warms the ScrollController offset cache for all rendered rows.
     * Called once after all rows are done rendering.
     *
     * This batches ALL offsetTop reads into a single layout flush, making
     * every subsequent D-pad Down press a pure O(1) WeakMap lookup.
     */
    _prewarmScrollCache() {
        const pageContent = this.$('.page-content');
        if (!pageContent) return;

        const mediaRows = this.$('#home-rows').querySelectorAll('.media-row');
        scrollController.prewarmOffsetCache(mediaRows, pageContent);
        log.debug(`Pre-warmed scroll cache for ${mediaRows.length} rows`);
    }

    /**
     * Compute optimal VirtualCardRow sizing (visibleCount / initialWindow)
     * based on actual card dimensions and viewport width.
     *
     * Card widths mirror the constants in VirtualCardRow constructor:
     *   Classic: landscape=400, portrait=240, margin=24
     *   Modern:  landscape=600, portrait=225, square=338, margin=40
     *   Scale factor from user preference (pref:classicCardSizeScale or
     *   pref:modernCardSizeScale).
     *
     * visibleCount = viewport + 2 (small buffer for smooth scrolling),
     * clamped to [6, 10]. This keeps DOM/GPU memory light on TV hardware
     * while giving enough lookahead for comfortable right-scrolling.
     *
     * initialWindow matches visibleCount so boot render and the first
     * interaction window are identical — no sudden DOM expansion on
     * the first right-press.
     *
     * @param {boolean} isLandscape
     * @param {string} cardType
     * @param {number} [containerWidth=0] - Measured row container width in
     *   design-canvas px (already unaffected by root display-scale zoom).
     * @returns {{ visibleCount: number, initialWindow: number }}
     */
    _computeRowSizing(isLandscape, cardType, containerWidth = 0) {
        const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows');
        const isModern = mediaLayout === 'modern';
        const isExpanded = mediaLayout === 'expanded';
        const isModernPosters = mediaLayout === 'modern-posters';
        const isExpanding = mediaLayout === 'expanding';
        const VIEWPORT_WIDTH = this._getRowSizingWidth(containerWidth);
        const SIDE_PADDING = 60;
        const MAX_VISIBLE = Math.ceil(parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10) * 0.8);

        let itemWidth, itemMargin;

        if (isExpanded) {
            const scale = parseFloat(storage.getItem('pref:expandedCardSizeScale')) || 1.2;

            if (cardType === 'square' || cardType === 'artist' || (isExpanded && cardType === 'person')) {
                itemWidth = Math.round(223 * scale);
            } else {
                itemWidth = Math.round(396 * scale);
            }
            itemMargin = Math.round(26 * scale);
        } else if (isModern || isModernPosters) {
            const scale = isModernPosters
                ? parseFloat(storage.getItem('pref:modernPostersCardSizeScale')) || 1.2
                : parseFloat(storage.getItem('pref:modernCardSizeScale')) || 1.2;

            if (cardType === 'square' || cardType === 'artist') {
                itemWidth = Math.round(223 * scale);
                itemMargin = Math.round(26 * scale);
            } else if (isLandscape) {
                itemWidth = Math.round(396 * scale);
                itemMargin = Math.round(26 * scale);
            } else {
                itemWidth = Math.round(212 * scale);
                itemMargin = Math.round(26 * scale);
            }
        } else if (isExpanding) {
            const scale = parseFloat(storage.getItem('pref:expandingCardSizeScale')) || 1.0;

            if (isLandscape) {
                itemWidth = Math.round(468 * scale);
            } else if (cardType === 'square' || cardType === 'artist') {
                itemWidth = Math.round(264 * scale);
            } else {
                itemWidth = Math.round(175.5 * scale);
            }
            itemMargin = Math.round(31 * scale);
        } else {
            const scale = parseFloat(storage.getItem('pref:classicCardSizeScale')) || 1.0;
            itemWidth = Math.round((isLandscape ? 400 : 240) * scale);
            itemMargin = Math.round(24 * scale);
        }

        const totalItemWidth = itemWidth + itemMargin;
        const usableWidth = Math.max(1, VIEWPORT_WIDTH - SIDE_PADDING * 2);
        // Round up so a partially visible card at the right edge is counted as
        // visible; otherwise the row can stop one card short and leave a gap.
        const visibleInViewport = Math.max(1, Math.ceil(usableWidth / totalItemWidth));

        // Viewport + 2 small buffer, clamped [6, 10]. initialWindow matches visibleCount
        // so the first right-press doesn't trigger a sudden DOM expansion.
        const visibleCount = Math.max(6, Math.min(MAX_VISIBLE, visibleInViewport + 2));
        const initialWindow = visibleCount;

        return { visibleCount, initialWindow };
    }

    /**
     * Resolve the row sizing width in design-canvas pixels.
     *
     * Uses the measured row container width when available. Falls back to the
     * viewport width divided by the active root display-scale zoom — CSS zoom
     * on <html> makes the raw window.innerWidth smaller than the layout canvas,
     * which otherwise undercounts how many cards fit on auto-scaled displays.
     *
     * @param {number} [containerWidth=0] - Measured container width
     * @returns {number} Width in design-canvas pixels
     * @private
     */
    _getRowSizingWidth(containerWidth = 0) {
        if (containerWidth > 0) return containerWidth;

        const rawWidth = window.innerWidth || 1920;
        let zoom = 1;
        try {
            if (typeof getComputedStyle === 'function') {
                zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
            }
            if (zoom === 1 && document.documentElement?.style) {
                const inlineZoom = parseFloat(document.documentElement.style.zoom);
                if (inlineZoom > 0) zoom = inlineZoom;
            }
        } catch (_) {
            // Ignore getComputedStyle failures on restricted platforms
        }
        return rawWidth / (zoom > 0 ? zoom : 1);
    }

    /**
     * Pre-warms the image cache for the first N items in a row.
     * Fires asynchronously in the background without blocking rendering.
     *
     * @param {RowDescriptor} descriptor
     * @param {Array} items
     */
    _preWarmImagesForRow(descriptor, items) {
        if (!items || items.length === 0) return;

        const isLandscape = descriptor.layout === 'landscape';
        let sizeType;
        if (descriptor.layout === 'landscape') {
            sizeType = 'card-backdrop';
        } else if (descriptor.layout === 'square') {
            sizeType = 'square';
        } else {
            sizeType = 'poster';
        }
        const { maxWidth, maxHeight, quality } = imageService.getParams(sizeType, descriptor.contextType);

        // VirtualCardRow already eagerly initiates loads for the first visibleCount cards.
        // To avoid duplicate network requests and connection pool starvation on Tizen,
        // pre-warm only the items beyond the visible window (horizontal scroll lookahead).
        const rowItemsEl = document.getElementById(`row-items-${descriptor.id}`);
        const rowWidth = rowItemsEl ? rowItemsEl.clientWidth : 0;
        const { visibleCount } = this._computeRowSizing(isLandscape, descriptor.cardType || 'poster', rowWidth);
        const subset = items.slice(visibleCount, visibleCount + IMAGE_PREWARM_PER_ROW);
        if (subset.length === 0) return;

        const urls = [];

        for (const item of subset) {
            const itemId = item.Id;
            let url = null;

            if (isLandscape) {
                // Landscape priority: Thumb → Backdrop → SeriesThumb → Primary
                if (item.ImageTags?.Thumb) {
                    url = api.getImageUrl(itemId, 'Thumb', { maxWidth, maxHeight, quality, tag: item.ImageTags.Thumb });
                } else if (item.BackdropImageTags?.length > 0) {
                    url = api.getImageUrl(itemId, 'Backdrop', { maxWidth, maxHeight, quality });
                } else if (item.SeriesId && item.SeriesThumbImageTag) {
                    url = api.getImageUrl(item.SeriesId, 'Thumb', {
                        maxWidth,
                        maxHeight,
                        quality,
                        tag: item.SeriesThumbImageTag
                    });
                } else if (item.ImageTags?.Primary) {
                    url = api.getImageUrl(itemId, 'Primary', {
                        maxWidth,
                        maxHeight,
                        quality,
                        tag: item.ImageTags.Primary
                    });
                } else if (item.SeriesId) {
                    // Fallback to parent series primary poster if no episode or landscape thumbnail exists
                    url = api.getImageUrl(item.SeriesId, 'Primary', {
                        maxWidth,
                        maxHeight,
                        quality,
                        ...(item.SeriesPrimaryImageTag ? { tag: item.SeriesPrimaryImageTag } : {})
                    });
                }
            } else {
                // Portrait priority: Item Primary → Series Primary
                if (item.ImageTags?.Primary) {
                    url = api.getImageUrl(itemId, 'Primary', {
                        maxWidth,
                        maxHeight,
                        quality,
                        tag: item.ImageTags.Primary
                    });
                } else if (item.SeriesId) {
                    url = api.getImageUrl(item.SeriesId, 'Primary', { maxWidth, maxHeight, quality });
                }
            }

            if (url) urls.push(url);
        }

        if (urls.length > 0) {
            // Non-blocking background preload
            imageCache.preload(urls);
        }
    }

    // =========================================================================
    // Library Dynamic Thumbnails (preserved from v1, unchanged)
    // =========================================================================

    /**
     * Resolves and attaches dynamic backdrop URLs to library objects.
     * Overrides the default folder image in CardRenderer.
     *
     * Fetches random items from each library and picks a usable artwork URL.
     * In 'static' mode, resolved URLs are cached in localStorage to avoid
     * repeated API calls across sessions.
     *
     * @param {Array} libraries
     * @param {'static'|'dynamic'} mode
     */
    async _enrichLibrariesWithDynamicThumbs(libraries, mode) {
        if (!libraries || libraries.length === 0) return;

        // Try single-pass batch fetch for all uncached libraries via Litefin plugin
        const uncachedLibs = libraries.filter((lib) => {
            if (mode === 'static') {
                const cacheKey = `libThumb:${lib.Id}`;
                const cachedUrl = storage.getItem(cacheKey);
                if (cachedUrl) {
                    lib._dynamicThumbUrl = cachedUrl;
                    this._applyDynamicThumbToCard(lib.Id, cachedUrl, lib.Name);
                    return false;
                }
            }
            return true;
        });

        let batchMap = null;
        if (uncachedLibs.length > 0) {
            const libIds = uncachedLibs.map((lib) => lib.Id);
            const rawBatch = await api.getLibraryThumbnails(libIds);
            if (rawBatch) {
                batchMap = {};
                for (const [key, val] of Object.entries(rawBatch)) {
                    batchMap[key.replace(/-/g, '').toLowerCase()] = val;
                }
            }
        }

        // Process libraries using batched candidates or fallback queries
        await Promise.all(
            libraries.map(async (lib) => {
                try {
                    const cacheKey = `libThumb:${lib.Id}`;

                    if (mode === 'static') {
                        const cachedUrl = storage.getItem(cacheKey);
                        if (cachedUrl) {
                            lib._dynamicThumbUrl = cachedUrl;
                            this._applyDynamicThumbToCard(lib.Id, cachedUrl, lib.Name);
                            return;
                        }
                    }

                    const normalizedId = String(lib.Id || '')
                        .replace(/-/g, '')
                        .toLowerCase();
                    const batchEntry = batchMap ? batchMap[normalizedId] : undefined;

                    // New plugin format: {Items: [...], ResolvedUrl: "..."}
                    // Old format: flat array [{...}, ...] (backwards compat)
                    const preResolvedUrl = batchEntry && !Array.isArray(batchEntry) ? batchEntry.ResolvedUrl : null;
                    let items = batchEntry ? (Array.isArray(batchEntry) ? batchEntry : batchEntry.Items || []) : [];

                    // Short-circuit: use pre-resolved URL from plugin directly
                    if (preResolvedUrl) {
                        lib._dynamicThumbUrl = preResolvedUrl;
                        this._applyDynamicThumbToCard(lib.Id, preResolvedUrl, lib.Name);
                        if (mode === 'static') {
                            storage.setItem(cacheKey, preResolvedUrl);
                        }
                        return;
                    }

                    // Fallback to individual API call if batch map didn't contain this library
                    if (!batchMap || batchEntry === undefined) {
                        const includeItemTypes = (() => {
                            switch (lib.CollectionType) {
                                case 'music':
                                    return 'MusicAlbum';
                                case 'musicvideos':
                                    return 'MusicVideo';
                                case 'livetv':
                                    return 'TvChannel';
                                case 'boxsets':
                                    return 'BoxSet';
                                case 'photos':
                                case 'homevideos':
                                    return 'Photo,Video';
                                case 'playlists':
                                    return 'Playlist';
                                default:
                                    return 'Movie,Series';
                            }
                        })();

                        if (lib.CollectionType === 'livetv') {
                            const ltvResponse = await api.getLiveTvChannels({
                                Limit: 50,
                                EnableImageTypes: 'Primary,Thumb,Backdrop',
                                Fields: 'ImageTags,BackdropImageTags'
                            });
                            const ltvItems = ltvResponse?.Items || [];
                            const validLtvItems = ltvItems.filter(
                                (item) =>
                                    item.ImageTags?.Primary ||
                                    item.ImageTags?.Thumb ||
                                    item.BackdropImageTags?.length > 0
                            );
                            items = validLtvItems.sort(() => 0.5 - Math.random()).slice(0, 5);
                        } else {
                            const response = await api.getItems({
                                ParentId: lib.Id,
                                SortBy: 'Random',
                                Recursive: true,
                                Limit: 5,
                                Fields: 'BackdropImageTags,ImageTags',
                                ImageTypeLimit: 1,
                                IncludeItemTypes: includeItemTypes,
                                EnableImageTypes: 'Backdrop,Thumb,Primary',
                                Filters: 'HasImage'
                            });
                            items = response?.Items || [];
                        }
                    }

                    if (items && items.length > 0) {
                        const { maxWidth, maxHeight, quality } = imageService.getParams('card-backdrop');
                        let resolvedUrl = null;

                        // Iterate candidates until we find a usable image URL
                        for (const item of items) {
                            if (lib.CollectionType === 'music') {
                                // Music: album art (Primary) → Thumb → Backdrop
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                }
                            } else if (lib.CollectionType === 'playlists') {
                                // Playlists: item's own Primary → Thumb → Backdrop
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                }
                            } else if (lib.CollectionType === 'boxsets') {
                                // Boxsets: item's own Primary → Thumb → Backdrop
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                }
                            } else if (
                                lib.CollectionType === 'photos' ||
                                lib.CollectionType === 'homevideos' ||
                                lib.CollectionType === 'musicvideos' ||
                                lib.CollectionType === 'livetv'
                            ) {
                                if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                }
                            } else {
                                // Standard: Backdrop → Thumb → Primary
                                if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                } else if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                }
                            }

                            if (resolvedUrl) break; // Stop at first valid result
                        }

                        // Broad fallback: if typed candidates had no usable image,
                        // cast a wider net without IncludeItemTypes restriction.
                        if (!resolvedUrl) {
                            log.debug(
                                `[DynamicThumb] ${lib.Name}: typed candidates had no image, trying broad fallback`
                            );

                            let fallbackResponse;
                            if (lib.CollectionType === 'livetv') {
                                // -----------------------------------------------------
                                // Live TV Fallback Thumbnail Randomization
                                // -----------------------------------------------------
                                // Query a wider set of 50 channels with image types enabled.
                                // We filter to channels with valid images and shuffle them locally
                                // to guarantee a working fallback thumbnail.
                                // -----------------------------------------------------
                                const ltvFallback = await api.getLiveTvChannels({
                                    Limit: 50,
                                    EnableImageTypes: 'Primary,Thumb,Backdrop',
                                    Fields: 'ImageTags,BackdropImageTags'
                                });

                                // Extract items safely
                                const ltvFallbackItems = ltvFallback?.Items || [];

                                // Keep only channels that have valid visual assets
                                const validFallbackItems = ltvFallbackItems.filter(
                                    (item) =>
                                        item.ImageTags?.Primary ||
                                        item.ImageTags?.Thumb ||
                                        item.BackdropImageTags?.length > 0
                                );

                                // Randomize the list of candidate fallback cards
                                const shuffledFallback = validFallbackItems.sort(() => 0.5 - Math.random());
                                fallbackResponse = { Items: shuffledFallback.slice(0, 10) };
                            } else {
                                fallbackResponse = await api.getItems({
                                    ParentId: lib.Id,
                                    SortBy: 'Random',
                                    Recursive: true,
                                    Limit: 10,
                                    Fields: 'BackdropImageTags,ImageTags',
                                    ImageTypeLimit: 1,
                                    EnableImageTypes: 'Backdrop,Thumb,Primary',
                                    Filters: 'HasImage'
                                });
                            }

                            for (const item of fallbackResponse?.Items ?? []) {
                                if (item.BackdropImageTags?.length > 0) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Backdrop', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.BackdropImageTags[0]
                                    });
                                } else if (item.ImageTags?.Primary) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Primary', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Primary
                                    });
                                } else if (item.ImageTags?.Thumb) {
                                    resolvedUrl = api.getImageUrl(item.Id, 'Thumb', {
                                        maxWidth,
                                        maxHeight,
                                        quality,
                                        tag: item.ImageTags.Thumb
                                    });
                                }
                                if (resolvedUrl) break;
                            }
                        }

                        if (resolvedUrl) {
                            lib._dynamicThumbUrl = resolvedUrl;
                            this._applyDynamicThumbToCard(lib.Id, resolvedUrl, lib.Name);
                            // Persist the resolved URL via StorageService in static mode so
                            // subsequent home page loads skip the API call entirely.
                            // Using storage.setItem() (not localStorage directly) keeps the
                            // in-memory cache consistent — the quota guard in flush() will
                            // auto-evict these keys if storage fills up.
                            if (mode === 'static') {
                                storage.setItem(cacheKey, resolvedUrl);
                            }
                        }
                    }
                } catch (e) {
                    log.warn(`Failed to fetch dynamic thumb for library ${lib.Name}`, e);
                }
            })
        );
    }

    /**
     * Updates the rendered library card's image to reflect the dynamic thumb URL,
     * and adds the overlay label if missing. The overlay is normally baked into the
     * card HTML at render time only when _dynamicThumbUrl was already set — since
     * enrichment runs after render, we inject it here.
     * @param {string} libId - Library ID
     * @param {string} url - New dynamic thumbnail URL
     * @param {string} [name] - Library display name (for overlay label)
     */
    _applyDynamicThumbToCard(libId, url, name) {
        const lazyImg = document.querySelector(`.media-card[data-item-id="${libId}"] .lazy`);
        if (!lazyImg) return;
        if (lazyImg.dataset.src === url) return;

        lazyImg.dataset.src = url;

        if (!lazyImg.classList.contains('loaded') && !lazyImg.hasAttribute('data-lazy-loading')) {
            lazyLoader.forceLoad(lazyImg);
        } else if (lazyImg.classList.contains('loaded')) {
            lazyImg.src = url;
        }

        // Insert overlay label when a dynamic thumbnail is applied and remove outside label
        const imageDiv = lazyImg.closest('.card-image');
        if (imageDiv && name && !imageDiv.querySelector('.card-overlay-label')) {
            imageDiv.insertAdjacentHTML(
                'afterbegin',
                `<div class="card-overlay-tint"></div><div class="card-overlay-label">${i18n.ensureBiDi(name)}</div>`
            );
            const card = lazyImg.closest('.media-card');
            const outsideInfo = card?.querySelector('.card-info:not(.inside)');
            if (outsideInfo) {
                outsideInfo.remove();
            }
        }
    }

    // =========================================================================
    // Page Data Cache (instant back-navigation)
    // =========================================================================

    /**
     * =========================================================================
     * Hide Played in Recently Added Resolver
     * =========================================================================
     * Resolves whether played content should be hidden from Recently Added rows.
     * Evaluates local storage preference first, then falls back to server
     * UserConfiguration.HidePlayedInLatest so server-configured state is honored.
     *
     * @returns {boolean} True if played items must be hidden from latest rows
     * @private
     */
    _shouldHidePlayedInLatest() {
        // Check for an explicit local preference override in storage
        const stored = storage.getItem('pref:hidePlayedInLatest');
        if (stored !== null && stored !== undefined) {
            return stored === 'true';
        }

        // Fall back to authoritative server user configuration
        const user = auth.getCurrentUser();
        return Boolean(user?.Configuration?.HidePlayedInLatest);
    }

    /**
     * Returns the cached homepage data if it exists and hasn't expired.
     * @returns {Object|null} Cache object or null
     */
    _getValidCache() {
        // Respect user preference — caching can be disabled via settings
        if (storage.getItem('pref:homeScreenCache') === 'false') {
            state.delete('home:pageCache');
            return null;
        }

        const cache = state.get('home:pageCache');
        if (!cache || !cache.rows || !cache.libraries) return null;

        // Never serve cache from a different user or server
        if (cache.serverUrl !== api._serverUrl || cache.userId !== api._userId) {
            state.delete('home:pageCache');
            return null;
        }

        // Invalidate if the user changed the row items limit while the cache was active
        const currentHomeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10);
        if (cache.homeRowLimit !== undefined && cache.homeRowLimit !== currentHomeRowLimit) {
            state.delete('home:pageCache');
            return null;
        }

        // Invalidate if the user changed the hide played in latest preference
        const currentHidePlayed = this._shouldHidePlayedInLatest();
        if (cache.hidePlayedInLatest !== undefined && cache.hidePlayedInLatest !== currentHidePlayed) {
            state.delete('home:pageCache');
            return null;
        }

        if (Date.now() - cache.timestamp > PAGE_CACHE_TTL) {
            state.delete('home:pageCache');
            return null;
        }

        // Invalidate when the Home Screen Sections plugin was switched on or off since caching
        if (!!cache.hssEnabled !== isHomeScreenSectionsEnabled(storage)) {
            state.delete('home:pageCache');
            return null;
        }

        return cache;
    }

    /**
     * Restores libraries and thumbnails from cache, skipping network calls.
     * @param {Object} cache
     */
    _restoreFromCache(cache) {
        this._libraries = cache.libraries;

        // Only restore cached thumb URLs when in static mode — dynamic mode
        // should show fresh images each load, and off mode should show none.
        const thumbMode = storage.getItem('pref:libraryThumbMode') || 'off';
        if (thumbMode === 'static' && cache.thumbUrls) {
            for (const lib of this._libraries) {
                const url = cache.thumbUrls[lib.Id];
                if (url) lib._dynamicThumbUrl = url;
            }
        }
    }

    /**
     * Attaches MDBList ratings to hero items (mutates items in place).
     * No-op when the MDBList plugin or the hero ratings preference is disabled.
     *
     * @param {Array} items - Hero carousel items
     * @returns {Promise<boolean>} True if enrichment ran
     * @private
     */
    async _enrichHeroItemsWithMdbList(items) {
        if (!items || items.length === 0) return false;
        if (storage.getItem('pref:heroCarouselMdbList') === 'false') return false;
        if (!pluginManager.isEnabled('mdblist-ratings')) return false;
        const mdblist = pluginManager.getPlugin('mdblist-ratings');
        if (!mdblist || !mdblist.plugin) return false;

        // Skip immediately if the plugin's server endpoints were flagged as unavailable
        if (mdblist.plugin._isServerAvailable === false) {
            log.info('MDBList server plugin capability unavailable for this session; skipping hero enrichment.');
            return false;
        }

        log.info('Enriching hero items with MDBList data (staggered)...');
        try {
            const enrichItem = async (item, index) => {
                if (!item || item._mdbMetadata || mdblist.plugin._isServerAvailable === false) return;
                // Prefer ProviderIds.Imdb and pass the item to avoid extra API calls; skip awards for carousel performance
                const imdbId = item.ProviderIds?.Imdb || item.ProviderIds?.imdb;
                const meta = await mdblist.plugin.getItemMetadata(item.Id, imdbId, false, item);
                if (meta) {
                    item._mdbMetadata = meta;
                    // Update the slide's meta row whether or not it is showing: slides are built
                    // once, so a slide that was not active when its ratings arrived never got them
                    if (this._hero && typeof this._hero.updateSlideMeta === 'function') {
                        this._hero.updateSlideMeta(index);
                    }
                }
            };

            // Enrich the active hero slide (index 0) first
            await enrichItem(items[0], 0);

            // Stagger remaining slides (1..N) with delays between requests
            if (items.length > 1) {
                const enrichRemaining = async () => {
                    for (let i = 1; i < items.length; i++) {
                        if (!this._isMounted || mdblist.plugin._isServerAvailable === false) break;

                        // Pause the staggered loop whenever user is actively pressing keys or scrolling
                        const isScrolling =
                            (scrollController && scrollController.isAnimating) ||
                            (typeof window !== 'undefined' &&
                                window.__scrollController &&
                                window.__scrollController.isAnimating);
                        const isUserActive = !idleGate.isBootLocked() && idleGate.isUserActive(2000);
                        if (isScrolling || isUserActive) {
                            await new Promise((resolve) => idleGate.runWhenIdle(resolve, 2000, 0));
                        } else {
                            await new Promise((resolve) => setTimeout(resolve, 350));
                        }

                        if (!this._isMounted || mdblist.plugin._isServerAvailable === false) break;
                        await enrichItem(items[i], i);
                    }
                };
                enrichRemaining().catch((err) => log.warn('Staggered hero MDBList enrichment error', err));
            }
        } catch (err) {
            log.warn('Enriching hero items failed, continuing with partial data', err);
        }
        return true;
    }

    /**
     * Waits for the plugin system and enriches hero items with MDBList ratings.
     *
     * @param {Array} items - Items backing the current hero carousel
     * @private
     */
    _scheduleHeroMdbEnrichment(items) {
        pluginManager
            .whenReady()
            .then(() => this._enrichHeroItemsWithMdbList(items))
            .catch((err) => log.warn('Deferred hero MDBList enrichment failed', err));
    }

    /**
     * Initializes the HeroCarousel component from a pre-fetched items array.
     * Extracted from _loadHeroCarousel() so it can be reused during cache restoration
     * without making any network calls — the items are already in memory.
     *
     * @param {Array} items - Previously fetched hero carousel items
     */
    _initHeroCarouselFromItems(items) {
        try {
            // Build the carousel instance from the cached items list
            this._hero = new HeroCarousel({ items });

            const placeholder = this.$('#home-hero-placeholder');
            if (placeholder) {
                // Read style prefs fresh — user may have changed them since the cache was written
                // Fallback to high-performance immersive style by default for fluid TV navigation.
                const carouselStyle = storage.getItem('pref:heroCarouselStyle') || 'immersive-performance';
                const isCompact = storage.getItem('pref:heroCarouselCompact') !== 'false';

                // Reset any stale classes before applying current style
                placeholder.className = '';
                placeholder.classList.add(`style-${carouselStyle}`);
                if (isCompact) {
                    placeholder.classList.add('style-compact');
                }

                // Inject the carousel markup and wire up its event listeners
                placeholder.innerHTML = this._hero.render();
                this._hero.init(placeholder.firstElementChild);

                // Seamless focus re-establishment: if the hero was the active focus target,
                // re-establish focus on the newly rendered live carousel container.
                // Seamless focus re-establishment: if the hero was the active focus target,
                // re-establish focus on the newly rendered live carousel container.
                // Respect initial focus setting when resolving default focus during cache restore.
                const activeSecFromCache = focusManager.getActiveSection();
                const curFocusedFromCache = focusManager.getFocused();
                const initialFocusPref = storage.getItem('pref:homeInitialFocus') || 'first-row';
                const shouldFocusHeroByDefault = initialFocusPref !== 'first-row';
                if (
                    activeSecFromCache === 'home-hero' ||
                    (shouldFocusHeroByDefault && (!curFocusedFromCache || !document.contains(curFocusedFromCache))) ||
                    placeholder.contains(curFocusedFromCache)
                ) {
                    if (!focusManager.isTrapped()) {
                        this.setActiveSection('home-hero', false);
                        focusManager.focusElement(placeholder.firstElementChild, {
                            instantScroll: true,
                            skipScroll: true
                        });
                    }
                }

                // Relink the first rendered row and the hero carousel after cache restoration
                const container = this.$('#home-rows');
                if (container) {
                    const firstRow =
                        container.querySelector('section[data-row-id]:not(.media-row--skeleton)') ||
                        container.querySelector('section[data-row-id]');
                    if (firstRow) {
                        const firstRowId = firstRow.getAttribute('data-row-id');
                        this._relinkAdjacentSections(container, firstRow, firstRowId);
                    }
                }

                log.info('Hero carousel restored from cache.');
            }
        } catch (e) {
            log.error('Failed to initialize Hero Carousel from cache', e);
        }
    }

    /**
     * Replaces each descriptor's fetchFn to return cached items instantly.
     * @param {RowDescriptor[]} descriptors
     * @param {Object<string, Array>} rowCache - Row ID -> items map
     * @param {Object<string, string>} [rowTitles] - Row ID -> title for rows whose title is resolved while fetching
     */
    _applyCachedRowData(descriptors, rowCache, rowTitles) {
        for (const desc of descriptors) {
            const cachedItems = rowCache[desc.id];
            if (cachedItems) {
                // Mark as already resolved in memory so Step 5 mounts cached rows eagerly.
                desc._hasCachedData = true;
                desc.fetchFn = () => Promise.resolve(cachedItems);
                if (rowTitles && rowTitles[desc.id]) desc.title = rowTitles[desc.id];
            }
        }
    }

    /**
     * Returns true when a row descriptor's data is already resolved in memory
     * (page cache restore, batch /Litefin/Items/Latest pre-fetch, in-memory library list,
     * or boot-prefetched Continue Watching / Next Up) so mounting it before splash
     * dismissal avoids late mid-scroll DOM insertion without extra network stalls.
     *
     * @param {RowDescriptor} descriptor - Row descriptor to inspect
     * @returns {boolean}
     * @private
     */
    _isDescriptorEagerReady(descriptor) {
        if (!descriptor) return false;
        if (descriptor._hasCachedData || Array.isArray(descriptor._preFetchedItems)) {
            return true;
        }
        return descriptor.id === 'my-media' || descriptor.id === 'resume' || descriptor.id === 'next-up';
    }

    /**
     * Computes how many leading descriptors to mount eagerly before hiding splash.
     * Covers EAGER_ROW_COUNT (6), expands across pre-fetched/in-memory rows up to
     * EAGER_PREFETCH_CAP (10) without letting an un-cached row block subsequent
     * in-memory rows, and honors any saved focus restoration target.
     *
     * @param {RowDescriptor[]} descriptors - Ordered list of home row descriptors
     * @param {number} targetIndex - Index of focus restoration target, or -1
     * @returns {number} Number of leading descriptors to mount eagerly
     * @private
     */
    _resolveEagerRowCount(descriptors, targetIndex) {
        let eagerCount = Math.min(EAGER_ROW_COUNT, descriptors.length);
        const prefetchCap = Math.min(EAGER_PREFETCH_CAP, descriptors.length);

        // Scan up to prefetchCap: if any row is eager-ready (e.g. pre-fetched
        // /Litefin/Items/Latest rows or cached data), expand eagerCount to cover it
        // so an earlier un-cached row never blocks in-memory rows from mounting eagerly.
        for (let i = eagerCount; i < prefetchCap; i++) {
            if (this._isDescriptorEagerReady(descriptors[i])) {
                eagerCount = i + 1;
            }
        }

        if (targetIndex !== -1 && targetIndex >= eagerCount) {
            eagerCount = targetIndex + 1;
        }

        return eagerCount;
    }

    /**
     * Reconciles an item's UserData against authoritative client playback state
     * captured when the player stopped. Prevents read-after-write race conditions
     * where the server's SQLite database has not finished committing the stop report.
     *
     * @param {Object} item - Media item with UserData
     * @private
     */
    _reconcileItemPlaybackState(item) {
        if (!item) return;

        // Retrieve last stopped snapshot from item-scoped key, bounded map, or singular fallback
        const lastStopped =
            state.get(`playback:lastStopped:${item.Id}`) ||
            state.get('playback:lastStoppedMap')?.[item.Id] ||
            (state.get('playback:lastStopped')?.itemId === item.Id ? state.get('playback:lastStopped') : null);

        if (!lastStopped) return;

        // Determine if local snapshot is still authoritative
        const lastPlayedMs = item.UserData?.LastPlayedDate ? new Date(item.UserData.LastPlayedDate).getTime() : 0;
        const isNewerThanServer = lastPlayedMs > 0 && lastStopped.timestamp > lastPlayedMs;
        const isRecent = Date.now() - lastStopped.timestamp < 900000; // 15 minutes

        if (!isRecent && !isNewerThanServer) return;

        item.UserData = item.UserData || {};
        if (lastStopped.isNearComplete) {
            item.UserData.Played = true;
            item.UserData.PlaybackPositionTicks = 0;
            item.UserData.UnplayedItemCount = 0;
        } else if (lastStopped.positionTicks > 0) {
            item.UserData.PlaybackPositionTicks = lastStopped.positionTicks;
        }
    }

    /**
     * Saves the current homepage data to the state cache,
     * so that back-navigation renders instantly without network calls.
     * Hero carousel items are also persisted so the carousel can be
     * re-initialized on restoration without any network calls.
     */
    _savePageCache() {
        // Respect user preference
        if (storage.getItem('pref:homeScreenCache') === 'false') {
            log.debug('Skipping _savePageCache: pref:homeScreenCache is disabled');
            return;
        }

        // If playback stopped within the last few seconds, avoid storing transitional
        // row data in the 24-hour page cache before the server fully settles.
        const lastStopped = state.get('playback:lastStopped');
        if (lastStopped && Date.now() - lastStopped.timestamp < 4000) {
            log.info('Skipping _savePageCache immediately after playback stop');
            return;
        }

        const rows = {};
        const rowTitles = {};
        for (const [id, entry] of this._rowRegistry) {
            if (entry.virtualRow && entry.virtualRow.items && entry.virtualRow.items.length > 0) {
                rows[id] = entry.virtualRow.items;
                // Recommendation titles name the chosen source, which is only known after the fetch.
                if (isRecommendationRowId(id)) rowTitles[id] = entry.descriptor.title;
            }
        }

        const thumbUrls = {};
        for (const lib of this._libraries) {
            if (lib._dynamicThumbUrl) {
                thumbUrls[lib.Id] = lib._dynamicThumbUrl;
            }
        }

        // Snapshot the hero carousel items so restoration skips the API call entirely.
        // HeroCarousel stores its items array on the instance as ._items.
        const heroItems = this._hero ? this._hero._items : [];

        // Track active homeRowLimit in snapshot so any future change automatically triggers invalidation
        const homeRowLimit = parseInt(storage.getItem('pref:homeRowsLimit') || 12, 10);

        // Snapshot current hidePlayedInLatest state so changes invalidate the page cache
        const hidePlayedInLatest = this._shouldHidePlayedInLatest();

        state.set('home:pageCache', {
            libraries: this._libraries,
            thumbUrls,
            rows,
            rowTitles,
            heroItems,
            hssSections: this._hssSections,
            hssEnabled: isHomeScreenSectionsEnabled(storage),
            hidePlayedInLatest,
            homeRowLimit,
            serverUrl: api._serverUrl,
            userId: api._userId,
            timestamp: Date.now()
        });

        log.info('Homepage data cached for instant back-navigation');
        this._wasPageCached = true;
    }

    /**
     * Serializes and caches homepage state for instant back-navigation.
     * Alias for _savePageCache().
     * @private
     */
    _cacheHomeState() {
        return this._savePageCache();
    }

    // =========================================================================
    // Focus Recovery & Back Button
    // =========================================================================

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

    onBack() {
        // Emit exit request to display the ExitDialog (or exit immediately if confirmation is disabled)
        eventBus.emit('app:exitRequested');

        // CRUCIAL: Return true to indicate to App.js that the back button was fully handled.
        // Returning undefined or false causes App.js to execute router.back(), which either pops
        // history incorrectly or emits a duplicate app:exitRequested event.
        return true;
    }
}

export default HomePage;
