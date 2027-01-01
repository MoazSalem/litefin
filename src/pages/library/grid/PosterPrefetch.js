import { imageCache } from '../../../utils/ImageCache.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { storage } from '../../../utils/StorageService.js';

export const PosterPrefetch = {
    /**
     * =========================================================================
     * SCHEDULE PROGRESSIVE IDLE IMAGE CHUNK LOADING
     * =========================================================================
     * When lazy loading is bypassed for low-page-size library grids (< 60 items),
     * we avoid flooding the network socket pool and GPU texture decoder on Frame 1
     * by loading the visible screen (first 14 cards) immediately and scheduling the
     * remaining cards in progressive batches of 10 during idle browser intervals.
     *
     * Falls back to a 50ms timer chain on older smart TV engines lacking
     * native window.requestIdleCallback support.
     *
     * @param {NodeList|HTMLElement[]} allCards - Array or NodeList of .media-card nodes
     * @param {number} startIndex - Card index to begin progressive chunk loading from
     * @private
     * =========================================================================
     */
    _scheduleIdleImageChunks(allCards, startIndex = 14) {
        if (!allCards || !allCards.length || this._isDestroyed) return;

        // Cancel any existing chunk processing loop before scheduling a new one
        this._cancelIdleChunkQueue();

        const chunkSize = 10;
        let currentIndex = startIndex;
        const totalCards = allCards.length;

        /*
         * Recursive step function executing one chunk of 10 card images
         * per idle slice or timer tick until the entire page is decoded.
         */
        const processNextChunk = () => {
            // Guard against unmounted page or completed card processing
            if (this._isDestroyed || currentIndex >= totalCards) {
                this._idleChunkId = null;
                this._idleChunkType = null;
                return;
            }

            // Slice out the current chunk window (up to 10 cards)
            const chunkEnd = Math.min(currentIndex + chunkSize, totalCards);
            for (let i = currentIndex; i < chunkEnd; i++) {
                const img = allCards[i].querySelector('img[data-src]');
                if (img) {
                    lazyLoader.forceLoad(img);
                }
            }
            currentIndex = chunkEnd;

            // If additional cards remain, schedule the next chunk
            if (currentIndex < totalCards) {
                if (typeof window.requestIdleCallback === 'function') {
                    this._idleChunkType = 'idle';
                    this._idleChunkId = window.requestIdleCallback(() => processNextChunk(), { timeout: 100 });
                } else {
                    this._idleChunkType = 'timer';
                    this._idleChunkId = setTimeout(processNextChunk, 50);
                }
            } else {
                this._idleChunkId = null;
                this._idleChunkType = null;
            }
        };

        // Dispatch the initial deferred chunk right after initial render frame
        if (typeof window.requestIdleCallback === 'function') {
            this._idleChunkType = 'idle';
            this._idleChunkId = window.requestIdleCallback(() => processNextChunk(), { timeout: 100 });
        } else {
            this._idleChunkType = 'timer';
            this._idleChunkId = setTimeout(processNextChunk, 50);
        }
    },

    /**
     * =========================================================================
     * CANCEL IDLE IMAGE CHUNK QUEUE
     * =========================================================================
     * Cancels any active idle callback or timer chain for progressive image loading.
     * Prevents memory leaks or orphaned async operations on navigation.
     * @private
     * =========================================================================
     */
    _cancelIdleChunkQueue() {
        if (this._idleChunkId !== null && this._idleChunkId !== undefined) {
            if (this._idleChunkType === 'idle' && typeof window.cancelIdleCallback === 'function') {
                window.cancelIdleCallback(this._idleChunkId);
            } else {
                clearTimeout(this._idleChunkId);
            }
            this._idleChunkId = null;
            this._idleChunkType = null;
        }
    },

    /**
     * =========================================================================
     * SCHEDULE IMAGE PRE-WARM (AFTER NAVIGATION FRAME)
     * =========================================================================
     * Separates critical navigation/DOM recycling work from noncritical image
     * fetches. Defers image pre-warming until after the navigation frame has painted
     * and only executes if the user is not continuing to navigate or scroll rapidly.
     *
     * @param {number} targetRow - The starting row index to pre-warm
     * @param {number} [rowCount=1] - Number of forward rows to pre-warm (defaults to 1)
     * @private
     * =========================================================================
     */
    _schedulePreWarm(targetRow, rowCount = 1) {
        if (!imageCache || this._isDestroyed) return;

        // Record timestamp of navigation step to detect continuous rapid motion
        this._lastGridNavTime = performance.now();

        // Cancel any pending pre-warm timer so rapid key repeats don't accumulate
        if (this._preWarmTimer) {
            clearTimeout(this._preWarmTimer);
            this._preWarmTimer = null;
        }

        // Schedule pre-warming after the navigation frame settles (150ms debounce)
        this._preWarmTimer = setTimeout(() => {
            this._preWarmTimer = null;
            if (this._isDestroyed) return;

            // If another navigation step occurred within 140ms, user is still moving rapidly
            if (performance.now() - (this._lastGridNavTime || 0) < 140) {
                return;
            }

            // If smooth scrolling animation is active, defer until transition settles
            if (lazyLoader && typeof lazyLoader._isScrolling === 'function' && lazyLoader._isScrolling()) {
                this._schedulePreWarm(targetRow, rowCount);
                return;
            }

            // Run pre-warm on the next idle animation frame
            requestAnimationFrame(() => {
                if (!this._isDestroyed) {
                    const [fromRow, rows, keep] = this._posterPrefetchRange(targetRow, rowCount);
                    this._preWarmUpcomingRows(fromRow, rows, keep);
                }
            });
        }, 150);
    },

    /**
     * Rows whose posters to pre-load (setting "Pre-load library posters", off by default).
     * A fixed page size pre-loads the whole page (150 items at most) once; infinite scroll
     * keeps the posters of the next 100 items ready and adds another 100 when the focus
     * gets within 50 items of the end. These posters are kept in memory until the page is
     * left, so the grid gets them from the memory cache like a library visited before.
     * The image cache only loads them while nothing scrolls. With the setting off, only
     * the row after the rendered rows is pre-loaded (as before).
     * @param {number} targetRow - First row after the rendered rows
     * @param {number} rowCount - Rows the caller asked for
     * @returns {Array} [fromRow, rowCount, keep]
     * @private
     */
    _posterPrefetchRange(targetRow, rowCount) {
        const items = this.state.items;
        const columns = this.state._gridColumns;
        if (storage.getItem('pref:libraryPosterPrefetch') !== 'true' || !items || !items.length || !columns) {
            return [targetRow, rowCount, false];
        }
        if (this._posterPrefetchItems !== items) {
            this._posterPrefetchItems = items;
            this._posterPrefetchEnd = 0;
        }
        if (!this.state.isInfinite) {
            if (this._posterPrefetchEnd) return [targetRow, rowCount, false];
            this._posterPrefetchEnd = items.length;
            return [0, Math.ceil(items.length / columns), true];
        }
        const BATCH = 100;
        const fromRow = Math.max(0, targetRow);
        const from = fromRow * columns;
        if (this._posterPrefetchEnd - from >= BATCH / 2) return [targetRow, rowCount, false];
        this._posterPrefetchEnd = Math.min(items.length, Math.max(this._posterPrefetchEnd, from) + BATCH);
        return [fromRow, Math.ceil(this._posterPrefetchEnd / columns) - fromRow, true];
    },

    /**
     * =========================================================================
     * PRE-WARM UPCOMING ROW POSTERS
     * =========================================================================
     * Resolves poster/backdrop URLs for media items in upcoming rows and feeds
     * them into imageCache.preload(). Pre-loaded images hit the browser's native
     * memory cache on arrival, providing instant, pop-in-free card rendering
     * when the rows cycle into the active DOM window.
     *
     * Work is deduplicated through an in-memory set to prevent redundant URL
     * resolution and duplicate in-flight requests.
     *
     * @param {number} targetRow - The starting row index to pre-warm
     * @param {number} [rowCount=1] - Number of forward rows to pre-warm (defaults to 1)
     * @param {boolean} [keep=false] - Keep the pre-loaded images in memory (see ImageCache)
     * =========================================================================
     */
    _preWarmUpcomingRows(targetRow, rowCount = 1, keep = false) {
        if (!imageCache || this._isDestroyed) return;
        const items = this.state.items;
        const columns = this.state._gridColumns;
        if (!items || !items.length || !columns) return;

        const totalRows = Math.ceil(items.length / columns);
        const startR = Math.max(0, targetRow);
        const endR = Math.min(totalRows, startR + rowCount);

        const startIdx = startR * columns;
        const endIdx = Math.min(items.length, endR * columns);
        if (startIdx >= endIdx) return;

        // The exact URLs the grid cards will request (same size and quality), taken from
        // the card markup itself (cached by CardRenderer). A URL built separately asked
        // for another size, so the browser cache never served a pre-loaded poster.
        const html = this._buildGridChunkHtml(items.slice(startIdx, endIdx));
        const SRC = 'data-src="';

        // Track pre-warmed image URLs in an instance Set to avoid repeating work
        if (!this._preWarmedUrls) {
            this._preWarmedUrls = new Set();
        }

        const urls = [];
        for (let at = html.indexOf(SRC); at !== -1; at = html.indexOf(SRC, at + 1)) {
            const end = html.indexOf('"', at + SRC.length);
            const url = html.slice(at + SRC.length, end).replace(/&amp;/g, '&');
            if (url && !url.startsWith('data:') && !this._preWarmedUrls.has(url)) {
                this._preWarmedUrls.add(url);
                urls.push(url);
            }
        }

        // Bound memory usage of pre-warm tracking registry
        if (this._preWarmedUrls.size > 800) {
            this._preWarmedUrls.clear();
        }

        if (urls.length > 0) {
            imageCache.preload(urls, { keep });
        }
    }
};
