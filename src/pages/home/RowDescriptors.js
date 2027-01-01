import { api, auth } from '../../api/index.js';
import { layoutManager } from '../../ui/LayoutManager.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { homeLayoutManager } from '../../utils/HomeLayoutManager.js';
import { shouldMergeResumeNextUp } from '../../utils/HomeRowPrefetch.js';
import { isHomeScreenSectionsEnabled } from '../../utils/HomeScreenSections.js';
import { log } from './HomeConfig.js';
import { collectionRows } from './CollectionRows.js';
import { mergedResumeRow, resumeRow, nextUpRow } from './ContinueWatching.js';

/**
 * @typedef {Object} RowDescriptor
 * @property {string}   id          - Stable unique ID (used for focus sections and layout preferences)
 * @property {string}   title       - Localized display title for the section header
 * @property {number}   priority    - Render order. Lower = renders first. Tied priorities render in parallel.
 * @property {Function} fetchFn     - async () => Array of Jellyfin items (or null if empty/skipped)
 * @property {'landscape'|'portrait'|'square'} layout - Card layout mode
 * @property {string}   [cardType]  - Passed to CardRenderer ('poster', 'square', etc.)
 * @property {string}   [contextType] - Spoiler/display context passed to CardRenderer
 */

export const RowDescriptors = {
    /**
     * Returns the ordered list of row descriptors for the home page.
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

        const collections = collectionRows(homeRowLimit);
        descriptors.push(mergeResumeNextUp ? mergedResumeRow(this, homeRowLimit) : resumeRow(this, homeRowLimit));
        descriptors.push(...collections);
        if (!mergeResumeNextUp) descriptors.push(nextUpRow(this, homeRowLimit));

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
    },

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
};
