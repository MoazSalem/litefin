import { router } from '../../core/Router.js';
import { storage } from '../../utils/StorageService.js';
import { homeLayoutManager } from '../../utils/HomeLayoutManager.js';
import { saveSectionList, isHomeScreenSectionsEnabled } from '../../utils/HomeScreenSections.js';
import { createAppHomeScreenSectionsProvider, isSeerrAvailable } from '../../utils/HomeScreenSectionsRuntime.js';
import { isHssRowId } from '../../utils/HomeScreenSectionsMapper.js';
import { log, EAGER_ROW_COUNT } from './HomeConfig.js';

export const HomeScreenSections = {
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
    },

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
    },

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
    },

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
    },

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
};
