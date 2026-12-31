import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { storage } from '../../../utils/StorageService.js';
import { state } from '../../../core/StateManager.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('PersonPage');

export const PersonLoading = {
    async _loadPersonDetails() {
        this.setLoading(true);

        try {
            // ────────────────────────────────────────────────────────────
            // 1. Fetch person metadata + render text (blocking)
            // ────────────────────────────────────────────────────────────
            this._person = await api.getPerson(this._personId);
            if (this._isDestroyed) return;
            this.title = this._person.Name;

            await this._renderPersonInfo();
            if (this._isDestroyed) return;

            // ────────────────────────────────────────────────────────────
            // 2. Fire poster/backdrop (non-blocking, fire-and-forget)
            // ────────────────────────────────────────────────────────────
            this._setSmartBackdrop();

            // ────────────────────────────────────────────────────────────
            // 3. Check if there is a saved focus state to restore
            // ────────────────────────────────────────────────────────────
            const focusStateKey = `person:lastFocusedItem:${this._personId}`;
            const savedFocusObj = state.get(focusStateKey);
            if (savedFocusObj?.filter) {
                // Restore the previously active tab filter
                this._selectedFilter = savedFocusObj.filter;
            }

            const hasFocusTarget =
                this._pendingNavState || (storage.getItem('pref:disableFocusRestore') !== 'true' && savedFocusObj);

            // ────────────────────────────────────────────────────────────
            // 4. Load works in visual order
            // ────────────────────────────────────────────────────────────
            const isArtist = this._person.Type === 'MusicArtist' || this._person.Type === 'Artist';

            // Hide tab switcher for music artists (they use Albums / Songs sections)
            const switcherContainer = this.$('#person-tab-switcher-container');
            if (switcherContainer) {
                switcherContainer.style.display = isArtist ? 'none' : 'flex';
            }

            if (isArtist) {
                // 4a. Try single-pass query first (Albums + Songs)
                const result = await api.getPersonItems(this._personId);
                if (this._isDestroyed) return;
                const items = result.Items || [];

                let albums = items.filter((i) => i.Type === 'MusicAlbum');
                let songs = items.filter((i) => i.Type === 'Audio');

                // Fallback to separate endpoints if neither type was returned (e.g. legacy server without plugin)
                if (albums.length === 0 && songs.length === 0) {
                    log.debug('Single-pass query returned no music items, calling fallback endpoints');
                    const [albumsResult, songsResult] = await Promise.all([
                        api.getArtistAlbums(this._personId),
                        api.getArtistSongs(this._personId)
                    ]);
                    if (this._isDestroyed) return;
                    albums = albumsResult.Items || [];
                    songs = songsResult.Items || [];
                }

                log.debug('Loaded artist works', { albums: albums.length, songs: songs.length });
                this._renderArtistWorks(albums, songs);

                // Dismiss loading after artist works are mounted
                this._finishLoading(hasFocusTarget, focusStateKey, savedFocusObj);
            } else {
                // 4b. Movies/Shows/Episodes — fetch all items first
                const result = await api.getPersonItems(this._personId);
                if (this._isDestroyed) return;
                this._items = result.Items || [];
                log.debug('Loaded items', {
                    total: this._items.length,
                    movies: this._items.filter((i) => i.Type === 'Movie').length,
                    shows: this._items.filter((i) => i.Type === 'Series').length,
                    episodes: this._items.filter((i) => i.Type === 'Episode').length
                });

                // Sync button active classes with restored filter
                const switcher = this.$('#person-tab-switcher');
                if (switcher) {
                    switcher.querySelectorAll('.person-tab-btn').forEach((b) => {
                        b.classList.toggle('active', b.dataset.filter === this._selectedFilter);
                    });
                }

                // ── Phase 1: Mount appearances grid first, then release loading ──
                // This lets the user interact immediately without waiting for episodes.
                this._renderAppearances();

                // Bind tab switcher events (All / Movies / Series)
                this._bindSwitcherEvents();

                // Re-apply backdrop now that _items is populated (for work-based fallback)
                this._setSmartBackdrop();

                // Dismiss loading / restore focus now that appearances are visible
                this._finishLoading(hasFocusTarget, focusStateKey, savedFocusObj);

                // ── Phase 2: Mount episodes grid in the next event loop tick ──
                // This ensures the browser paints + yields focus before we do more DOM work.
                this._episodesTimer = setTimeout(() => {
                    this._episodesTimer = null;
                    this._renderEpisodes();
                    // Re-link focus chain to include the newly added episodes section
                    this._registerWorkSections();
                    // Background: fetch and apply character role names once episodes are in DOM too
                    this._loadRolesInBackground();
                }, 0);
            }
        } catch (error) {
            if (this._isDestroyed) return;
            log.error('Failed to load', error);
            this.showError('Failed to load person details');
            this.setLoading(false);
        }
    },

    /**
     * Finalizes page load: places focus (restoring saved state if available) and
     * dismisses the loading overlay. Called after the primary appearances grid is
     * mounted so the user can interact without waiting for the episodes grid.
     *
     * @param {boolean} hasFocusTarget - Whether a saved focus target exists to restore.
     * @param {string}  focusStateKey  - State key used to look up the saved focus object.
     * @param {object}  savedFocusObj  - The previously saved focus state object (may be null).
     */
    _finishLoading(hasFocusTarget, focusStateKey, savedFocusObj) {
        requestAnimationFrame(() => {
            if (this._isDestroyed) return;
            let lastFocusedObj = null;

            if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                lastFocusedObj = savedFocusObj;
            } else {
                state.delete(focusStateKey);
            }

            let restoredFocus = false;

            if (lastFocusedObj) {
                const targetId = lastFocusedObj.itemId;
                const sectionId = lastFocusedObj.sectionId;

                const sectionConfig = focusManager.getSectionConfig(sectionId);
                const sectionContainer = sectionConfig ? sectionConfig.container : this.el;

                const savedCard = sectionContainer?.querySelector(
                    `[data-item-id="${targetId}"], [data-id="${targetId}"]`
                );

                if (savedCard) {
                    const actualSectionId = sectionConfig ? sectionId : 'person-appearances-items';
                    this.setActiveSection(actualSectionId, false);
                    focusManager.focusElement(savedCard, { instantScroll: true });
                    restoredFocus = true;
                }

                state.delete(focusStateKey);
            }

            if (!restoredFocus) {
                // Default: land focus on the action bar (favorite button, etc.)
                this.setActiveSection('person-fav-actions');
            }

            // Page is now interactive — hide the loading overlay
            this.setLoading(false);
        });
    }
};
