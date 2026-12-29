/**
 * ============================================================================
 * Litefin Tizen - Play Queue Service
 * ============================================================================
 * Manages the queue of items to play (episodes, boxsets, etc).
 * Handles:
 * - Next/Previous automated navigation
 * - Cross-season episode fetching
 * - BoxSet/Collection sequencing
 *
 * ============================================================================
 */

import { api } from '../api/index.js';
import { logger } from '../utils/Logger.js';
import { PlayerSettings } from '../utils/PlayerSettings.js';

const log = logger.create('PlayQueue');

/**
 * How long PlayQueue.init() waits for the queue (series episodes, album,
 * collection, additional parts…) before playback starts with the item alone.
 * A healthy server answers in a fraction of this. A stalled one held the
 * start for ApiClient's 30 s timeout per request (two for an episode), or
 * without a limit on Chromium < 66, whose AbortController polyfill cannot
 * abort fetch(). The full queue is put in place when it arrives.
 */
const QUEUE_START_WAIT_MS = 2000;
// Walk short watched runs, then resolve both sides from one lightweight list.
const MAX_WATCHED_HOPS = 2;
const NEIGHBOUR_FIELDS = 'Overview,Chapters,MediaSources,Trickplay';

/** Queue state a build produces; see PlayQueue._adoptQueue(). */
const BUILT_QUEUE_FIELDS = [
    '_queue',
    '_unshuffledQueue',
    '_currentIndex',
    '_episodeSeriesId',
    '_seriesAllEpisodes',
    '_seriesWindowStartIndex',
    '_seriesWindowEndIndex',
    '_useIdBatchFetch'
];

// ============================================================================
// PlaylistItemId Stamping
// ============================================================================
//
// Each item that enters the queue is given a session-unique PlaylistItemId
// (e.g. "playlistItem0", "playlistItem1", ...). This mirrors jellyfin-web's
// addUniquePlaylistItemId() pattern and is required for the NowPlayingQueue
// field in playback reports — the server uses it to identify queue slots
// independently of the item's actual Jellyfin Id.
//
let _playlistItemCounter = 0;

/**
 * Stamp a PlaylistItemId onto an item if it doesn't already have one.
 * Safe to call multiple times on the same item.
 * @param {Object} item - Queue item to stamp
 */
function _stampPlaylistItemId(item) {
    if (!item.PlaylistItemId) {
        item.PlaylistItemId = `playlistItem${_playlistItemCounter++}`;
    }
}

import { eventBus } from './EventBus.js';

class PlayQueue {
    constructor() {
        this._queue = [];
        this._unshuffledQueue = []; // Holds the original order when shuffling
        this._currentIndex = -1;
        this._isInitialized = false;
        this._contextType = null; // 'boxset' | 'playlist' | null
        this._contextId = null;

        // Shuffle / Repeat state
        this._repeatMode = 'RepeatNone'; // 'RepeatNone' | 'RepeatAll' | 'RepeatOne'
        this._shuffleMode = false;

        // Advanced by clear(): a build for an earlier queue is dropped
        this._queueGeneration = 0;

        // Dynamic TV Series Episode Queue window tracking
        this._episodeSeriesId = null;
        this._seriesAllEpisodes = null;
        this._seriesWindowStartIndex = 0;
        this._useIdBatchFetch = false;
        // Series index after the last episode loaded. Not derived from the
        // queue length: items inserted later (a Local Intros pre-roll, "play
        // next") would move the next window one episode on for each of them.
        this._seriesWindowEndIndex = 0;
        this._isLoadingMore = false;
    }

    /**
     * Get current repeat mode
     * @returns {string}
     */
    getRepeatMode() {
        return this._repeatMode;
    }

    /**
     * Set the repeat mode
     * @param {string} mode - 'RepeatNone', 'RepeatAll', 'RepeatOne'
     */
    setRepeatMode(mode) {
        if (['RepeatNone', 'RepeatAll', 'RepeatOne'].includes(mode)) {
            this._repeatMode = mode;
            if (mode === 'RepeatAll') this.loadEpisodeWindow();
            log.info(`RepeatMode set to: ${mode}`);
            eventBus.emit('playqueue:updated', {
                repeatMode: this._repeatMode,
                shuffleMode: this._shuffleMode
            });
        }
    }

    /**
     * Get current shuffle mode
     * @returns {boolean}
     */
    getShuffleMode() {
        return this._shuffleMode;
    }

    /**
     * Toggle shuffle mode on the current queue.
     * The flag is kept across clear() and init(); App.js resets it on every play that is not a shuffle play.
     * @param {boolean} isShuffled
     */
    setShuffleMode(isShuffled) {
        if (this._shuffleMode === isShuffled) return;

        this._shuffleMode = isShuffled;
        if (isShuffled && this._adjacent) {
            this.loadEpisodeWindow();
            return;
        }
        log.info(`ShuffleMode set to: ${isShuffled}`);

        if (!this._isInitialized || this._queue.length === 0) {
            // State is saved but queue is empty, so no sorting needed yet
            return;
        }

        this._applyShuffle();
    }

    /**
     * Internal helper to apply shuffle/unshuffle based on _shuffleMode.
     * Ensures consistent behavior across setShuffleMode and init.
     */
    _applyShuffle() {
        if (!this._isInitialized || this._queue.length === 0) return;

        const currentItem = this.getCurrentItem();
        if (!currentItem) return;

        if (this._shuffleMode) {
            // Already shuffled? Avoid re-shuffling if un-shuffled queue exists
            // This prevents "shuffling the shuffle" and losing the origin
            if (this._unshuffledQueue.length > 0) return;

            // 1. Save original queue
            this._unshuffledQueue = [...this._queue];

            // 2. Remove the currently playing item from the pool to be shuffled
            const remainingItems = this._queue.filter((item) => item.PlaylistItemId !== currentItem.PlaylistItemId);

            // 3. Shuffle remaining items (Fisher-Yates)
            for (let i = remainingItems.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [remainingItems[i], remainingItems[j]] = [remainingItems[j], remainingItems[i]];
            }

            // 4. Rebuild queue: current item stays at front, shuffled items follow
            this._queue = [currentItem, ...remainingItems];
            this._currentIndex = 0;

            log.debug(`Shuffle applied to ${this._queue.length} items`);
        } else {
            // Restore original sort order
            if (this._unshuffledQueue.length > 0) {
                this._queue = [...this._unshuffledQueue];
                this._unshuffledQueue = []; // clear memory

                // Recalculate index of currently playing item
                this._currentIndex = this._queue.findIndex(
                    (item) => item.PlaylistItemId === currentItem.PlaylistItemId
                );

                if (this._currentIndex === -1) this._currentIndex = 0;
                log.debug('Shuffle restored to original order');
            }
        }

        eventBus.emit('playqueue:updated', {
            repeatMode: this._repeatMode,
            shuffleMode: this._shuffleMode
        });
    }

    /**
     * Initialize queue based on the starting item.
     * Fetches adjacent items if possible.
     * @param {Object} item - The currently playing item
     * @param {string} [contextType] - Optional context (e.g., 'boxset' if launched from a collection)
     * @param {string} [contextId] - Optional context ID (e.g., the BoxSet ID)
     * @param {string} [boxsetSortBy] - Optional sort field for BoxSet queues (e.g., 'PremiereDate', 'SortName')
     */
    async init(item, contextType = null, contextId = null, boxsetSortBy = null, additionalParts = null) {
        log.info('PlayQueue.init called', { itemId: item?.Id, contextType, contextId, boxsetSortBy });
        this.clear();
        this._contextType = contextType;
        this._contextId = contextId;
        this._isInitialized = true;
        const generation = this._queueGeneration;

        // Explicit collections, shuffle and repeat-all need their own ordering.
        if (
            item?.Type === 'Episode' &&
            item.SeriesId &&
            !['playlist', 'season', 'boxset', 'music'].includes(contextType) &&
            !this._shuffleMode &&
            this._repeatMode !== 'RepeatAll'
        ) {
            _stampPlaylistItemId(item);
            this._queue = [item];
            this._currentIndex = 0;
            this._adjacent = {
                anchor: item,
                episodes: [item],
                skipPlayed: !PlayerSettings.get('enableRewatchingInNextUp'),
                pending: null,
                expansion: null
            };
            this._refreshNeighbours(item);
            return;
        }

        // ====================================================================
        // The queue is built on a separate instance and put in place when it
        // is complete, so playback does not have to wait for a slow server
        // (see QUEUE_START_WAIT_MS), and a build that finishes after another
        // init() never writes into the newer queue.
        // ====================================================================
        const staging = new PlayQueue();
        staging._contextType = contextType;
        staging._contextId = contextId;
        staging._isInitialized = true;
        staging._shuffleMode = this._shuffleMode;
        staging._repeatMode = this._repeatMode;

        if ((item.Type === 'Movie' || item.Type === 'Video') &&
            !['playlist', 'season', 'boxset', 'music'].includes(contextType)) {
            _stampPlaylistItemId(item);
            this._queue = [item];
            this._currentIndex = 0;
            const scope = api.itemMetadataScope;
            const pending = staging._build(item, contextType, contextId, boxsetSortBy, additionalParts).then(() => {
                if (this.pendingAdditionalParts === pending) this.pendingAdditionalParts = null;
                if (scope === api.itemMetadataScope) this._adoptQueue(generation, staging);
            });
            this.pendingAdditionalParts = pending;
            return;
        }

        const build = staging
            ._build(item, contextType, contextId, boxsetSortBy)
            .then(() => this._adoptQueue(generation, staging));

        let waitTimer = null;
        const waited = await Promise.race([
            build.then(() => 'built'),
            new Promise((resolve) => {
                waitTimer = setTimeout(() => resolve('timeout'), QUEUE_START_WAIT_MS);
            })
        ]);
        clearTimeout(waitTimer);

        if (waited === 'timeout' && generation === this._queueGeneration && this._queue.length === 0) {
            log.warn(
                `Queue for ${item?.Id} not loaded after ${QUEUE_START_WAIT_MS} ms — starting with the item alone, the rest follows when it arrives`
            );
            _stampPlaylistItemId(item);
            this._queue = [item];
            this._currentIndex = 0;
        }
    }

    // Keep only the immediate series neighbours until the menu needs a wider window.
    _refreshNeighbours(item) {
        const state = this._adjacent;
        if (!state || !state.episodes.includes(item)) return;
        state.anchor = item;
        const lookup = { item };
        state.lookup = lookup;
        const pending = this._fetchNeighbours(state, lookup);
        state.pending = pending;
        pending.then(() => {
            if (state.pending === pending) state.pending = null;
        });
    }

    async _seriesManifest(item, enableRewatching) {
        const response = await api.getEpisodes(item.SeriesId, {
            Limit: 10000,
            EnableUserData: true,
            Fields: 'Id,SeriesId,SeasonId,IndexNumber,ParentIndexNumber,UserData'
        });
        const episodes = response?.Items || [];
        return enableRewatching ? episodes : episodes.filter((e) => e.Id === item.Id || !e.UserData?.Played);
    }

    async _requestNeighbours(seriesId, id) {
        const response = await api.getEpisodes(seriesId, {
            AdjacentTo: id,
            Limit: 3,
            EnableUserData: true,
            Fields: NEIGHBOUR_FIELDS
        });
        const items = response?.Items || [];
        const index = items.findIndex((episode) => episode.Id === id);
        if (index < 0 || index > 1 || items.length - index > 2 || response?.TotalRecordCount > 3) {
            throw new Error('Unexpected AdjacentTo response');
        }
        return [items[index - 1], items[index + 1]];
    }

    async _fetchNeighbours(state, lookup) {
        const { item } = lookup;
        const active = () => this._adjacent === state && state.lookup === lookup;
        try {
            const sides = await this._requestNeighbours(item.SeriesId, item.Id);
            if (!active()) return;
            // The anchor is always retained, even when the user chose a watched episode.
            const watched = (episode) => state.skipPlayed && episode?.UserData?.Played;
            const publish = () => {
                const previous = watched(sides[0]) ? null : sides[0];
                const next = watched(sides[1]) ? null : sides[1];
                this._replaceNeighbours(state, [previous, item, next].filter(Boolean));
            };
            publish();
            if (!state.skipPlayed) return;

            // Search independently so a slow previous lookup never hides a ready Next.
            const walk = async (candidate, side) => {
                for (let hop = 0; watched(candidate) && hop < MAX_WATCHED_HOPS; hop++) {
                    if (!active() || lookup.fallback) return;
                    const pair = await this._requestNeighbours(item.SeriesId, candidate.Id);
                    if (!active() || lookup.fallback) return;
                    candidate = pair[side];
                    sides[side] = candidate;
                    if (candidate && !watched(candidate)) publish();
                }
                // Reject the combined search as soon as either side needs the manifest.
                // Waiting for the other direction could delay an otherwise ready autoplay.
                if (watched(candidate)) throw new Error('Watched run exceeds adjacency budget');
            };
            await Promise.all(sides.map(walk));
        } catch (error) {
            if (!active()) return;
            if (state.skipPlayed) return this._resolveFromManifest(state, lookup);
            log.warn('Episode neighbour lookup failed, trying the series window', error);
            return this.loadEpisodeWindow();
        }
    }

    async _resolveFromManifest(state, lookup) {
        lookup.fallback = true;
        if (state.expansion) return state.expansion;
        const { item } = lookup;
        const active = () => this._adjacent === state && state.lookup === lookup;
        try {
            const episodes = await this._seriesManifest(item, false);
            if (!active()) return;
            const index = episodes.findIndex((episode) => episode.Id === item.Id);
            if (index < 0) return;
            const neighbours = episodes.slice(Math.max(0, index - 1), index + 2);
            const byId = new Map(state.episodes.map((episode) => [episode.Id, episode]));
            const missing = neighbours.filter((episode) => !byId.has(episode.Id));
            if (missing.length) {
                const result = await api.getItems({
                    Ids: missing.map((episode) => episode.Id).join(','),
                    EnableUserData: true,
                    Fields: NEIGHBOUR_FIELDS
                });
                if (!active()) return;
                for (const episode of result?.Items || []) byId.set(episode.Id, episode);
            }
            // /Items has its own order. Keep the series order, including aired specials.
            this._replaceNeighbours(state, neighbours.map((episode) => byId.get(episode.Id) || episode));
        } catch (error) {
            log.warn('Could not resolve unwatched neighbours from the series manifest', error);
        }
    }

    // Preserve the playing object, session IDs and manually inserted items (including
    // Local Intros). Only objects returned by the previous series lookup can roll off.
    _replaceNeighbours(state, items) {
        const current = this._queue[this._currentIndex];
        const existing = new Map(state.episodes.map((episode) => [episode.Id, episode]));
        const episodes = items.map((episode) => existing.get(episode.Id) || episode);
        episodes.forEach(_stampPlaylistItemId);
        const queue = [...episodes];
        let insertion = queue.indexOf(state.anchor);
        for (const entry of this._queue) {
            if (state.episodes.includes(entry)) {
                const index = queue.indexOf(entry);
                if (index >= 0) insertion = index + 1;
            } else {
                queue.splice(insertion++, 0, entry);
            }
        }
        if (!queue.includes(current)) return;
        state.episodes = episodes;
        this._queue = queue;
        this._currentIndex = queue.indexOf(current);
        eventBus.emit('playqueue:updated', { repeatMode: this._repeatMode, shuffleMode: this._shuffleMode });
    }

    get pendingNeighbours() {
        return this._adjacent?.pending || this._adjacent?.expansion;
    }

    selectQueueItem(snapshot, index) {
        if (!this._adjacent && !this._expandedFromNeighbours) {
            this.setQueue(snapshot, index);
            return;
        }
        this._currentIndex = index;
        this._refreshNeighbours(this._queue[index]);
    }

    loadEpisodeWindow() {
        const state = this._adjacent;
        if (!state) return;
        if (!state.expansion) {
            state.expansion = this._expandNeighbours(state);
        }
        return state.expansion;
    }

    async _expandNeighbours(state) {
        const staging = new PlayQueue();
        await staging._initEpisodeQueue(state.anchor);
        if (this._adjacent !== state) return;
        state.expansion = null;
        if (!staging._seriesAllEpisodes?.length || !staging._queue.some((e) => e.Id === state.anchor.Id)) return;
        this._adjacent = null;
        this._expandedFromNeighbours = true;
        for (const field of BUILT_QUEUE_FIELDS) {
            if (field !== '_queue' && field !== '_currentIndex') this[field] = staging[field];
        }
        this._replaceNeighbours(state, staging._queue);
        if (this._shuffleMode) this._applyShuffle();
    }

    /**
     * Build the queue for init() on this (staging) instance.
     * @private
     */
    async _build(item, contextType, contextId, boxsetSortBy, additionalParts = null) {
        try {
            if ((contextType === 'boxset' || contextType === 'music') && (contextId || item.ParentId)) {
                // Prioritize collection context if explicitly provided.
                // Pass through the sort order so the queue matches the display grid.
                await this._initBoxSetQueue(item, contextId || item.ParentId, boxsetSortBy);
            } else if (contextType === 'season' && contextId) {
                // Season-specific shuffle: fetch only episodes for this season
                await this._initSeasonQueue(item, contextId);
            } else if (contextType === 'playlist' && contextId) {
                // Playlist: fetch ALL items in the user's playlist, preserving server order
                await this._initPlaylistQueue(item, contextId);
            } else if (item.Type === 'Episode' && item.SeriesId) {
                await this._initEpisodeQueue(item);
            } else if (item.Type === 'TvChannel') {
                await this._initLiveTvQueue(item);
            } else if (item.Type === 'Audio' && item.AlbumId) {
                // Auto-init album queue for songs played standalone
                await this._initBoxSetQueue(item, item.AlbumId);
            } else {
                // Standalone item (Movie, Video, etc.) — check for additional parts and queue
                await this._initMultiPartOrStandaloneQueue(item, additionalParts);
            }

            // If shuffle mode was flipped on BEFORE the queue was initialized
            // (e.g. user pressed a Play Shuffled button on the library UI)
            if (this._shuffleMode) {
                this._applyShuffle();
            }
        } catch (error) {
            log.error('Failed to initialize play queue:', error);
            // Fallback to single item
            this._queue = [item];
            this._currentIndex = 0;
        }
    }

    /**
     * Put a queue built by init() in place, unless clear() or a newer init()
     * came first. When playback already started with the item alone, the OSD
     * is told about the full queue.
     * @private
     * @param {number} generation - _queueGeneration when the build started
     * @param {PlayQueue} staging - Instance the queue was built on
     */
    _adoptQueue(generation, staging) {
        if (generation !== this._queueGeneration) {
            log.info('Dropping a queue built for an earlier playback');
            return;
        }
        // Playback already started with the item alone (see init()). Items may
        // have been added around it since (Local Intros' pre-roll, insertNext()),
        // and the cursor is on the item that is actually playing.
        const liveQueue = this._queue;
        const liveIndex = this._currentIndex;
        const liveUnshuffled = this._unshuffledQueue.length > 0 ? this._unshuffledQueue : liveQueue;
        const playing = liveQueue.length > 0;
        const built = staging._queue[staging._currentIndex];
        for (const field of BUILT_QUEUE_FIELDS) {
            this[field] = staging[field];
        }
        // The live queue takes the place of the item the queue was built
        // around. This also keeps the instance playback started with: PlayerPage
        // merged the item's full details into it and holds on to it.
        if (playing && built) {
            const builtIndex = this._currentIndex;
            this._queue = [...this._queue.slice(0, builtIndex), ...liveQueue, ...this._queue.slice(builtIndex + 1)];
            this._currentIndex = builtIndex + liveIndex;
            const unshuffledIndex = this._unshuffledQueue.indexOf(built);
            if (unshuffledIndex !== -1) {
                this._unshuffledQueue = [
                    ...this._unshuffledQueue.slice(0, unshuffledIndex),
                    ...liveUnshuffled,
                    ...this._unshuffledQueue.slice(unshuffledIndex + 1)
                ];
            }
        }
        // Shuffle toggled while the queue was loading
        if (this._shuffleMode !== staging._shuffleMode) {
            this._applyShuffle();
        }
        log.info(`Queue initialized with ${this._queue.length} items. Current Index: ${this._currentIndex}`);
        if (playing) {
            eventBus.emit('playqueue:updated', {
                repeatMode: this._repeatMode,
                shuffleMode: this._shuffleMode
            });
        }
    }

    /**
     * Build play queue for standalone items (Movies, Videos) with support for multi-part items.
     * Checks if the item has additional video parts (Part 2, Part 3, etc.) and appends them
     * to ensure seamless continuous playback across split files.
     *
     * @param {Object} item - The starting media item
     * @private
     */
    async _initMultiPartOrStandaloneQueue(item, additionalParts) {
        log.debug('Initializing standalone or multi-part queue for item:', item.Id);

        // Always stamp the primary item with a session-unique PlaylistItemId
        _stampPlaylistItemId(item);

        // Default queue contains single item
        this._queue = [item];
        this._currentIndex = 0;

        // Query Jellyfin server for additional video parts if item indicates PartCount > 1
        // or for Movie/Video types which might contain split files
        if (item.PartCount > 1 || item.Type === 'Movie' || item.Type === 'Video') {
            try {
                // Primary item ID to query additional parts for
                const targetId = additionalParts?.rootId || item.PrimaryItemId || item.Id;
                const [parts, primary] = await Promise.all([
                    additionalParts?.items || api.getAdditionalParts(targetId).then((response) => response?.Items || []),
                    targetId === item.Id
                        ? item
                        : additionalParts?.primary || api.getItem(targetId).catch(() => null)
                ]);
                const seenIds = new Set();
                const queue = [primary, ...parts].filter((part) => {
                    if (!part?.Id || seenIds.has(part.Id)) return false;
                    seenIds.add(part.Id);
                    return true;
                }).map((part) => part.Id === item.Id ? item : {
                    ...part, UserData: part.UserData ? { ...part.UserData } : undefined
                });
                if (!seenIds.has(item.Id)) queue.unshift(item);
                queue.forEach(_stampPlaylistItemId);
                this._queue = queue;
                this._currentIndex = queue.indexOf(item);
            } catch (err) {
                log.warn('Failed to fetch additional parts for item in PlayQueue:', err);
            }
        }
    }

    /**
     * Build the play queue for Live TV channels.
     * Fetches the full channel list so users can navigate via the OSD queue.
     * @param {Object} currentItem - The starting channel
     * @private
     */
    async _initLiveTvQueue(currentItem) {
        log.debug('Building Live TV channel queue');

        // Fetch the full channel list (up to 2000) with logical sorting.
        // This ensures the OSD Queue matches the user's expected EPG order.
        const response = await api.getLiveTvChannels({
            Limit: 2000,
            SortBy: 'Number,SortName',
            SortOrder: 'Ascending'
        });

        const channels = response.Items || [];

        // Stamp every channel with a session-unique PlaylistItemId
        channels.forEach(_stampPlaylistItemId);

        this._queue = channels;

        // Locate the starting channel
        this._currentIndex = this._queue.findIndex((c) => c.Id === currentItem.Id);

        // Fallback: if not found, prepend the current item
        if (this._currentIndex === -1) {
            _stampPlaylistItemId(currentItem);
            this._queue.unshift(currentItem);
            this._currentIndex = 0;
        }
    }

    /**
     * Clear and reset the queue.
     * Note: we do NOT reset _playlistItemCounter since it's module-level
     * and intentionally survives queue resets to keep IDs globally unique
     * within the app session.
     */
    clear() {
        this._queueGeneration++;
        this.pendingAdditionalParts = null;
        this._adjacent = null;
        this._expandedFromNeighbours = false;
        this._queue = [];
        this._unshuffledQueue = [];
        this._currentIndex = -1;
        this._isInitialized = false;
        this._contextType = null;
        this._contextId = null;

        // Reset dynamic episode queue window state
        this._episodeSeriesId = null;
        this._seriesAllEpisodes = null;
        this._seriesWindowStartIndex = 0;
        this._seriesWindowEndIndex = 0;
        this._isLoadingMore = false;
        // Should NOT clear RepeatMode and ShuffleMode - they are user preferences
    }

    /**
     * Get a shallow copy of the full queue.
     * Used by PlayerPage to build the NowPlayingQueue payload for playback reports.
     * Each item will have a PlaylistItemId stamped on it.
     * @returns {Object[]}
     */
    getQueue() {
        return this._queue;
    }

    /**
     * Explicitly replace the queue with a new ordered list.
     *
     * Called when a remote controller sends a queue-manipulation Play command
     * (e.g. remove item, reorder, jump-to-item). This bypasses the normal
     * async init() path so it can be applied mid-playback without re-fetching
     * anything from the server.
     *
     * Any items that already have a PlaylistItemId (carried over from the
     * server's NowPlayingQueue) are kept as-is; new ones are stamped fresh.
     *
     * @param {Object[]} items        - Full ordered array of media items
     * @param {number}   currentIndex - Index of the item that should be current
     */
    setQueue(items, activeIndex = 0) {
        log.info('PlayQueue.setQueue called', { itemCount: items?.length, activeIndex });
        this.clear();

        if (!items || !Array.isArray(items) || items.length === 0) {
            log.warn('Attempted to set an empty or invalid queue.');
            return;
        }

        // Stamp PlaylistItemIds to ensure uniqueness
        items.forEach(_stampPlaylistItemId);

        this._queue = items;
        this._currentIndex = Math.max(0, Math.min(activeIndex, this._queue.length - 1));
        this._isInitialized = true;

        if (this._shuffleMode) {
            this._shuffleMode = false;
            this.setShuffleMode(true);
        }

        log.info(`Queue set manually with ${this._queue.length} items. Current Index: ${this._currentIndex}`);
    }

    /**
     * Insert one or more items immediately after the current index.
     * Useful for pre-roll intros and adding items "up next".
     * @param {Object|Object[]} items - Item(s) to insert
     */
    insertNext(items) {
        const toInsert = Array.isArray(items) ? items : [items];
        if (toInsert.length === 0) return;

        log.debug('PlayQueue.insertNext', { count: toInsert.length, afterIndex: this._currentIndex });

        // Stamp every item with a session-unique PlaylistItemId
        toInsert.forEach(_stampPlaylistItemId);

        // Splice into the queue starting at the position AFTER current index
        const insertIndex = this._currentIndex + 1;
        this._queue.splice(insertIndex, 0, ...toInsert);

        eventBus.emit('playqueue:updated', {
            queue: this._queue,
            currentIndex: this._currentIndex,
            repeatMode: this._repeatMode,
            shuffleMode: this._shuffleMode
        });
    }

    /**
     * Insert one or more items at a specific index.
     * If safeIndex <= _currentIndex, the _currentIndex is shifted right.
     * @param {number} index - Desired index to insert at
     * @param {Object|Object[]} items - Item(s) to insert
     */
    insertAt(index, items) {
        const toInsert = Array.isArray(items) ? items : [items];
        if (toInsert.length === 0) return;

        const safeIndex = Math.max(0, Math.min(index, this._queue.length));
        log.debug('PlayQueue.insertAt', { count: toInsert.length, atIndex: safeIndex });

        toInsert.forEach(_stampPlaylistItemId);

        this._queue.splice(safeIndex, 0, ...toInsert);

        // If we inserted before the current item, we must shift the index to maintain track continuity
        if (safeIndex <= this._currentIndex) {
            this._currentIndex += toInsert.length;
        }

        eventBus.emit('playqueue:updated', {
            queue: this._queue,
            currentIndex: this._currentIndex,
            repeatMode: this._repeatMode,
            shuffleMode: this._shuffleMode
        });
    }

    /**
     * Inject one or more pre-roll items at the CURRENT index.
     * The old item at the current index (and everything after it) is shifted right.
     * Since the index is not modified, playback seamlessly transitions to the first injected item.
     * @param {Object|Object[]} items - Item(s) to inject
     */
    injectPreRoll(items) {
        const toInsert = Array.isArray(items) ? items : [items];
        if (toInsert.length === 0) return;

        log.debug('PlayQueue.injectPreRoll', { count: toInsert.length, atIndex: this._currentIndex });

        toInsert.forEach(_stampPlaylistItemId);

        // Splice exactly at the current active pointer
        this._queue.splice(this._currentIndex, 0, ...toInsert);

        // We DO NOT modify this._currentIndex!
        // It now naturally points to the first injected item.

        eventBus.emit('playqueue:updated', {
            queue: this._queue,
            currentIndex: this._currentIndex,
            repeatMode: this._repeatMode,
            shuffleMode: this._shuffleMode
        });
    }

    /**
     * Get the current active index within the queue
     */
    getCurrentIndex() {
        return this._currentIndex;
    }

    /**
     * Check if there is a next item
     * Handles both loaded queue items and series boundary expansions
     * @returns {boolean}
     */
    hasNext() {
        if (this._queue.length === 0) return false;
        if (this._repeatMode === 'RepeatAll') return true;
        if (this._currentIndex < this._queue.length - 1) return true;

        // If at the end of the loaded slice, check if more series episodes remain in the manifest
        if (this._episodeSeriesId && this._seriesAllEpisodes?.length) {
            if (this._seriesWindowEndIndex < this._seriesAllEpisodes.length) {
                return true;
            }
        }
        return false;
    }

    /**
     * Check if there is a previous item
     * Handles both loaded queue items and series boundary expansions
     * @returns {boolean}
     */
    hasPrevious() {
        if (this._queue.length === 0) return false;
        if (this._repeatMode === 'RepeatAll') return true;
        if (this._currentIndex > 0) return true;

        // If at index 0 of the loaded slice, check if earlier series episodes exist in the manifest
        if (this._episodeSeriesId && this._seriesWindowStartIndex > 0) {
            return true;
        }
        return false;
    }

    /**
     * Get the next item without moving the index
     * Automatically requests background queue expansion when nearing the window boundary
     * @returns {Object|null}
     */
    peekNext() {
        if (!this.hasNext()) return null;

        let nextIndex = this._currentIndex + 1;
        if (nextIndex >= this._queue.length && this._repeatMode === 'RepeatAll') {
            nextIndex = 0; // Wrap around
        }

        // Trigger dynamic preload ahead of time so the next batch is ready before playback ends
        this._maybeExpandQueue('next');

        return this._queue[nextIndex] || null;
    }

    /**
     * Get the previous item without moving the index
     * Automatically requests background queue expansion when nearing the start boundary
     * @returns {Object|null}
     */
    peekPrevious() {
        if (!this.hasPrevious()) return null;

        let prevIndex = this._currentIndex - 1;
        if (prevIndex < 0 && this._repeatMode === 'RepeatAll') {
            prevIndex = this._queue.length - 1; // Wrap around
        }

        // Trigger dynamic preload ahead of time
        this._maybeExpandQueue('previous');

        return this._queue[prevIndex] || null;
    }

    /**
     * Advance to next item
     * Automatically preloads next batch of episodes if approaching queue boundary
     * @returns {Object|null} The new item, or null if end of queue
     */
    advance() {
        if (!this.hasNext()) return null;

        this._currentIndex++;
        if (this._currentIndex >= this._queue.length && this._repeatMode === 'RepeatAll') {
            this._currentIndex = 0; // Wrap around
        }

        // Trigger dynamic preloading if approaching window boundary
        this._maybeExpandQueue('next');
        this._refreshNeighbours(this._queue[this._currentIndex]);

        return this._queue[this._currentIndex];
    }

    /**
     * Go back to previous item
     * Automatically preloads previous batch of episodes if approaching queue boundary
     * @returns {Object|null} The new item, or null if start of queue
     */
    goBack() {
        if (!this.hasPrevious()) return null;

        this._currentIndex--;
        if (this._currentIndex < 0 && this._repeatMode === 'RepeatAll') {
            this._currentIndex = this._queue.length - 1; // Wrap around
        }

        // Trigger dynamic preloading if approaching window boundary
        this._maybeExpandQueue('previous');
        this._refreshNeighbours(this._queue[this._currentIndex]);

        return this._queue[this._currentIndex];
    }

    getCurrentItem() {
        if (this._currentIndex === -1) return null;

        // Proactively verify if current position is near window edges to preload seamlessly
        if (this._episodeSeriesId) {
            const remainingAhead = this._queue.length - 1 - this._currentIndex;
            if (remainingAhead <= 5) {
                this._maybeExpandQueue('next');
            }
            if (this._currentIndex <= 5) {
                this._maybeExpandQueue('previous');
            }
        }

        return this._queue[this._currentIndex];
    }

    /**
     * Public helper to guarantee an item possesses a session-unique PlaylistItemId.
     * Stamping items prior to reporting prevents desynchronization with the server's
     * session manager and ensures parity with jellyfin-web playlist tracking.
     *
     * @param {Object} item - Media item candidate
     * @returns {string|null} The resolved PlaylistItemId
     */
    stampPlaylistItemId(item) {
        if (!item) return null;
        _stampPlaylistItemId(item);
        return item.PlaylistItemId;
    }

    // ========================================================================
    // Internal Queue Builders
    // ========================================================================

    /**
     * ========================================================================
     * Dynamic Episode Queue Builder (Series Playback)
     * ========================================================================
     * Builds an optimized playback queue centered around the target episode.
     * Instead of naively retrieving all 500+ or 1,000+ episodes with heavy metadata
     * (chapters, media sources, trickplay, overview), which saturates memory
     * and crashes on constrained TV hardware, this implementation:
     *
     * 1. Fetches a lightweight series episode manifest (minimal fields).
     * 2. Locates the active episode index in the entire series sequence.
     * 3. Calculates a dynamic sliding window: [currentIndex - limit, currentIndex + limit].
     * 4. Fetches full metadata only for the windowed subset.
     * 5. Enables automated background expansion when approaching window boundaries.
     *
     * @param {Object} currentItem - The starting episode item
     * @private
     */
    async _initEpisodeQueue(currentItem) {
        log.debug('Building dynamic episode queue for series:', currentItem.SeriesId);

        // Retrieve configured episode window limit (default: 50 before, 50 after)
        const windowLimit = Math.max(10, PlayerSettings.get('playQueueEpisodeLimit') || 50);
        const enableRewatching = Boolean(PlayerSettings.get('enableRewatchingInNextUp'));

        try {
            // Step 1: Fetch lightweight manifest of all episodes across all seasons
            // Request minimal fields (plus UserData so watched episodes can be skipped when rewatching is off)
            const allSeriesEpisodes = await this._seriesManifest(currentItem, enableRewatching);

            // Step 2: Locate the active episode within the series sequence
            let currentIdx = allSeriesEpisodes.findIndex((e) => e.Id === currentItem.Id);

            // If the series has no episodes or the item could not be found in the manifest,
            // fall back gracefully to a single-item queue to keep playback running.
            if (allSeriesEpisodes.length === 0 || currentIdx === -1) {
                log.warn('[PlayQueue] Item not found in series manifest. Falling back to single-item queue.');
                _stampPlaylistItemId(currentItem);
                this._queue = [currentItem];
                this._currentIndex = 0;
                return;
            }

            // Step 3: Handle Shuffle vs Sequential playback
            if (this._shuffleMode) {
                // For shuffle mode across massive series, shuffle the full manifest order
                // while locking the currently selected item at the front.
                const remainingManifest = allSeriesEpisodes.filter((e) => e.Id !== currentItem.Id);
                for (let i = remainingManifest.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [remainingManifest[i], remainingManifest[j]] = [remainingManifest[j], remainingManifest[i]];
                }
                this._seriesAllEpisodes = [allSeriesEpisodes[currentIdx], ...remainingManifest];
                this._seriesWindowStartIndex = 0;
                currentIdx = 0;
            } else {
                // Store natural chronological series sequence
                this._seriesAllEpisodes = allSeriesEpisodes;
            }

            this._episodeSeriesId = currentItem.SeriesId;

            // Step 4: Compute sliding window boundaries
            // We want [currentIdx - windowLimit] to [currentIdx + windowLimit]
            const startIndex = Math.max(0, currentIdx - windowLimit);
            const endIndex = Math.min(this._seriesAllEpisodes.length - 1, currentIdx + windowLimit);
            const countToFetch = endIndex - startIndex + 1;

            this._seriesWindowStartIndex = startIndex;

            log.info(
                `[PlayQueue] Fetching window: startIndex=${startIndex}, count=${countToFetch}, total=${this._seriesAllEpisodes.length}`
            );

            // Step 5: Fetch full rich metadata ONLY for the windowed slice
            // Use ID batch fetch whenever the manifest is shuffled or filtered (rewatching disabled),
            // since StartIndex/Limit on the server would not align with a filtered manifest.
            this._useIdBatchFetch = this._shuffleMode || !enableRewatching;
            let windowItems = [];
            if (this._useIdBatchFetch) {
                // Fetch exact window items by IDs to preserve filtered/shuffled manifest order
                const windowIds = this._seriesAllEpisodes.slice(startIndex, startIndex + countToFetch).map((e) => e.Id);
                const itemsResponse = await api.getItems({
                    Ids: windowIds.join(','),
                    Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay,UserData'
                });
                const fetchedMap = new Map((itemsResponse?.Items || []).map((i) => [i.Id, i]));
                windowItems = windowIds.map((id) => fetchedMap.get(id)).filter(Boolean);
            } else {
                // For sequential order, standard StartIndex + Limit is optimal and fast
                const fullResponse = await api.getEpisodes(currentItem.SeriesId, {
                    StartIndex: startIndex,
                    Limit: countToFetch,
                    Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay'
                });
                windowItems = fullResponse?.Items || [];
            }

            // Step 6: Stamp session-unique PlaylistItemId onto each episode
            windowItems.forEach(_stampPlaylistItemId);
            this._queue = windowItems;

            // Step 7: Resolve the exact current index inside our windowed queue
            this._currentIndex = this._queue.findIndex((e) => e.Id === currentItem.Id);

            // Safety check: if currentItem was missing from window response, prepend it
            if (this._currentIndex === -1) {
                _stampPlaylistItemId(currentItem);
                this._queue.unshift(currentItem);
                this._currentIndex = 0;
            }

            log.info(
                `[PlayQueue] Dynamic queue ready: windowSize=${this._queue.length}, currentIndex=${this._currentIndex}`
            );
        } catch (error) {
            log.error('[PlayQueue] Failed to build dynamic episode queue:', error);
            _stampPlaylistItemId(currentItem);
            this._queue = [currentItem];
            this._currentIndex = 0;
        }
        this._seriesWindowEndIndex = this._seriesWindowStartIndex + this._queue.length;
    }

    /**
     * Dynamically expand the queue in either direction ('next' or 'previous')
     * when the playback cursor approaches either boundary of the loaded window.
     * @param {'next'|'previous'} direction
     * @private
     */
    async _maybeExpandQueue(direction) {
        if (!this._episodeSeriesId || !this._seriesAllEpisodes?.length || this._isLoadingMore) {
            return;
        }
        // A queue put in place while the episodes load (setQueue() from a
        // remote control, a new init()) is not this series' window any more
        const generation = this._queueGeneration;

        const windowLimit = Math.max(10, PlayerSettings.get('playQueueEpisodeLimit') || 50);
        const threshold = Math.min(5, Math.floor(windowLimit / 4));

        if (direction === 'next') {
            const remainingAhead = this._queue.length - 1 - this._currentIndex;
            const currentWindowEnd = this._seriesWindowEndIndex;

            if (remainingAhead <= threshold && currentWindowEnd < this._seriesAllEpisodes.length) {
                this._isLoadingMore = true;
                try {
                    const fetchCount = Math.min(windowLimit, this._seriesAllEpisodes.length - currentWindowEnd);
                    log.info(`[PlayQueue] Preloading next ${fetchCount} episodes...`);

                    let newItems = [];
                    if (this._useIdBatchFetch) {
                        const nextIds = this._seriesAllEpisodes
                            .slice(currentWindowEnd, currentWindowEnd + fetchCount)
                            .map((e) => e.Id);
                        const res = await api.getItems({
                            Ids: nextIds.join(','),
                            Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay,UserData'
                        });
                        const map = new Map((res?.Items || []).map((i) => [i.Id, i]));
                        newItems = nextIds.map((id) => map.get(id)).filter(Boolean);
                    } else {
                        const res = await api.getEpisodes(this._episodeSeriesId, {
                            StartIndex: currentWindowEnd,
                            Limit: fetchCount,
                            Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay'
                        });
                        newItems = res?.Items || [];
                    }

                    if (generation !== this._queueGeneration) {
                        log.info('[PlayQueue] Queue replaced while loading the next episodes — dropping them');
                        return;
                    }
                    if (newItems.length > 0) {
                        newItems.forEach(_stampPlaylistItemId);
                        this._queue.push(...newItems);
                        this._seriesWindowEndIndex = currentWindowEnd + newItems.length;
                        log.info(`[PlayQueue] Appended ${newItems.length} episodes. Queue size: ${this._queue.length}`);
                        eventBus.emit('playqueue:updated', {
                            queue: this._queue,
                            currentIndex: this._currentIndex,
                            repeatMode: this._repeatMode,
                            shuffleMode: this._shuffleMode
                        });
                    }
                } catch (err) {
                    log.warn('[PlayQueue] Failed to preload next episodes:', err);
                } finally {
                    // clear() already reset it for the new queue
                    if (generation === this._queueGeneration) this._isLoadingMore = false;
                }
            }
        } else if (direction === 'previous') {
            if (this._currentIndex <= threshold && this._seriesWindowStartIndex > 0) {
                this._isLoadingMore = true;
                try {
                    const fetchCount = Math.min(windowLimit, this._seriesWindowStartIndex);
                    const prevStartIndex = this._seriesWindowStartIndex - fetchCount;
                    log.info(`[PlayQueue] Preloading previous ${fetchCount} episodes...`);

                    let prevItems = [];
                    if (this._useIdBatchFetch) {
                        const prevIds = this._seriesAllEpisodes
                            .slice(prevStartIndex, prevStartIndex + fetchCount)
                            .map((e) => e.Id);
                        const res = await api.getItems({
                            Ids: prevIds.join(','),
                            Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay,UserData'
                        });
                        const map = new Map((res?.Items || []).map((i) => [i.Id, i]));
                        prevItems = prevIds.map((id) => map.get(id)).filter(Boolean);
                    } else {
                        const res = await api.getEpisodes(this._episodeSeriesId, {
                            StartIndex: prevStartIndex,
                            Limit: fetchCount,
                            Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay'
                        });
                        prevItems = res?.Items || [];
                    }

                    if (generation !== this._queueGeneration) {
                        log.info('[PlayQueue] Queue replaced while loading the previous episodes — dropping them');
                        return;
                    }
                    if (prevItems.length > 0) {
                        prevItems.forEach(_stampPlaylistItemId);
                        this._queue.unshift(...prevItems);
                        this._seriesWindowStartIndex = prevStartIndex;
                        this._currentIndex += prevItems.length;
                        log.info(
                            `[PlayQueue] Prepended ${prevItems.length} episodes. Queue size: ${this._queue.length}`
                        );
                        eventBus.emit('playqueue:updated', {
                            queue: this._queue,
                            currentIndex: this._currentIndex,
                            repeatMode: this._repeatMode,
                            shuffleMode: this._shuffleMode
                        });
                    }
                } catch (err) {
                    log.warn('[PlayQueue] Failed to preload previous episodes:', err);
                } finally {
                    // clear() already reset it for the new queue
                    if (generation === this._queueGeneration) this._isLoadingMore = false;
                }
            }
        }
    }

    /**
     * Build the play queue for a BoxSet (collection) or music album.
     *
     * @param {Object} currentItem - The item playback started on
     * @param {string} parentId - The BoxSet/Album ID
     * @param {string|null} [sortBy] - Sort field to use ('PremiereDate', 'SortName',
     *   'DateModified'). Defaults to 'PremiereDate' when not provided, matching the
     *   Litefin default display order for collections.
     */
    async _initBoxSetQueue(currentItem, parentId, sortBy = 'PremiereDate') {
        log.debug('Building BoxSet queue for parent:', parentId, '| sortBy:', sortBy);

        // Fetch movies, episodes, and audio separately to maintain UI-like ordering.
        // All three fetches share the same sort field so the full queue is consistent
        // with whatever Display Order the user has chosen for this collection.
        /*
         * Request RunTimeTicks for movies, episodes, and audio in BoxSet queues.
         * This ensures any queued successor item retains duration metadata needed
         * for server scrobbling and playback completion overrides.
         */
        const [moviesResponse, episodesResponse, audioResponse] = await Promise.all([
            api.getItems({
                ParentId: parentId,
                Recursive: true,
                IncludeItemTypes: 'Movie',
                SortBy: sortBy,
                SortOrder: 'Ascending',
                Limit: 100,
                Fields: 'RunTimeTicks,Trickplay'
            }),
            api.getItems({
                ParentId: parentId,
                Recursive: true,
                IncludeItemTypes: 'Episode',
                SortBy: sortBy,
                SortOrder: 'Ascending',
                Limit: 100,
                Fields: 'RunTimeTicks,Trickplay'
            }),
            api.getItems({
                ParentId: parentId,
                Recursive: true,
                IncludeItemTypes: 'Audio',
                SortBy:
                    this._contextType === 'music' || currentItem.Type === 'Audio'
                        ? 'ParentIndexNumber,IndexNumber,SortName'
                        : sortBy,
                SortOrder: 'Ascending',
                Limit: 100,
                Fields: 'RunTimeTicks'
            })
        ]);

        let audios = audioResponse.Items || [];

        // Fallback for virtual music albums or artist collections where tracks
        // are linked by AlbumId or ArtistIds rather than folder-level ParentId
        if (audios.length === 0 && (this._contextType === 'music' || currentItem.Type === 'Audio')) {
            const albumAudioRes = await api.getItems({
                AlbumIds: parentId,
                Recursive: true,
                IncludeItemTypes: 'Audio',
                SortBy: 'ParentIndexNumber,IndexNumber,SortName',
                SortOrder: 'Ascending',
                Limit: 100,
                Fields: 'RunTimeTicks'
            });

            if (albumAudioRes?.Items?.length > 0) {
                audios = albumAudioRes.Items;
            } else {
                // Check if the container is an Artist
                const artistAudioRes = await api.getItems({
                    ArtistIds: parentId,
                    Recursive: true,
                    IncludeItemTypes: 'Audio',
                    SortBy: 'ParentIndexNumber,IndexNumber,SortName',
                    SortOrder: 'Ascending',
                    Limit: 100,
                    Fields: 'RunTimeTicks'
                });
                if (artistAudioRes?.Items?.length > 0) {
                    audios = artistAudioRes.Items;
                }
            }
        }

        const movies = moviesResponse.Items || [];
        const episodes = episodesResponse.Items || [];

        // Combine: Movies first, then Episodes, then Audio, and stamp each with a PlaylistItemId
        this._queue = [...movies, ...episodes, ...audios];
        this._queue.forEach(_stampPlaylistItemId);

        // Find our starting index
        this._currentIndex = this._queue.findIndex((item) => item.Id === currentItem.Id);

        if (this._currentIndex === -1) {
            // Fallback: stamp and prepend current item if not found in the collection results
            _stampPlaylistItemId(currentItem);
            this._queue.unshift(currentItem);
            this._currentIndex = 0;
        }
    }

    async _initSeasonQueue(currentItem, seasonId) {
        log.debug('Building Season queue for:', seasonId);

        // Fetch only episodes for this specific season
        /*
         * Fetch season episodes with RunTimeTicks included in the requested fields
         * to guarantee accurate playback duration on consecutive episodes.
         */
        const response = await api.getEpisodes(currentItem.SeriesId, {
            SeasonId: seasonId,
            Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay'
        });

        const episodes = response.Items || [];
        episodes.forEach(_stampPlaylistItemId);

        this._queue = episodes;
        this._currentIndex = this._queue.findIndex((e) => e.Id === currentItem.Id);

        if (this._currentIndex === -1) {
            _stampPlaylistItemId(currentItem);
            this._queue.unshift(currentItem);
            this._currentIndex = 0;
        }
    }

    /**
     * Build a play queue from a Jellyfin Playlist.
     *
     * Uses the dedicated /Playlists/{id}/Items endpoint so server-defined
     * ordering is preserved exactly, and each item carries a PlaylistItemId
     * for SyncPlay queue tracking.
     *
     * Unlike BoxSet which is organised by type (Movies, Episodes, Audio),
     * a Playlist can be mixed media in any user-defined order — we respect
     * that order faithfully and do NOT re-sort.
     *
     * @param {Object} currentItem - The item playback started on
     * @param {string} playlistId  - The Playlist container item ID
     */
    async _initPlaylistQueue(currentItem, playlistId) {
        log.debug('Building Playlist queue for:', playlistId);

        // Fetch all items from the playlist endpoint — this preserves the
        // server-defined order and includes PlaylistItemId per entry.
        // We also request Trickplay and MediaSources for a richer player
        // experience (chapter thumbnails, stream selection) without a second fetch.
        const response = await api.getPlaylistItems(playlistId, {
            Fields: 'Overview,RunTimeTicks,Chapters,MediaSources,Trickplay'
        });

        const items = response?.Items || [];

        // Stamp every queued item with a session-unique PlaylistItemId so
        // the NowPlayingQueue payload sent to the server has valid slot IDs.
        items.forEach(_stampPlaylistItemId);

        this._queue = items;

        // Locate the starting position — match by item Id.
        // Note: if the user started from a random item (shuffle play), this
        // finds its natural position in the list; shuffling is then applied
        // afterwards by PlayQueue.init() if _shuffleMode is true.
        this._currentIndex = this._queue.findIndex((e) => e.Id === currentItem.Id);

        // Fallback: if the API result didn't include the starting item
        // (race condition, server mismatch, item removed mid-session),
        // prepend it so playback still begins correctly.
        if (this._currentIndex === -1) {
            _stampPlaylistItemId(currentItem);
            this._queue.unshift(currentItem);
            this._currentIndex = 0;
        }

        log.info(
            `[PlayQueue] Playlist queue built: ${this._queue.length} items, starting at index ${this._currentIndex}`
        );
    }
}

export const playQueue = new PlayQueue();
