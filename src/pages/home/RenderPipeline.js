import { api } from '../../api/index.js';
import { state } from '../../core/StateManager.js';
import { router } from '../../core/Router.js';
import { focusManager } from '../../ui/FocusManager.js';
import { layoutManager } from '../../ui/LayoutManager.js';
import { lazyLoader } from '../../utils/LazyLoader.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { log } from './HomeConfig.js';

export const RenderPipeline = {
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
            // Always mounts EAGER_ROW_COUNT plus any focus restoration target, and
            // contiguously includes pre-fetched / in-memory core rows (up to
            // EAGER_PREFETCH_CAP) before hiding the splash screen so pre-fetched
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
};
