import { router } from '../../core/Router.js';
import { focusManager } from '../../ui/FocusManager.js';
import { i18n } from '../../utils/i18n.js';
import { log } from './LibraryConfig.js';

export const LibraryTabs = {
    _isSubView() {
        return !!(
            this.params.genreId ||
            this.params.studioId ||
            this.params.year ||
            this.params.personId ||
            this.params.tagName ||
            this.params.searchTerm ||
            this.params.includeItemTypes
        );
    },

    _renderTabs() {
        const collectionType = this.state.libraryInfo?.CollectionType || 'movies';
        const tabsContainer = this.$('#library-tabs');

        // Hide tabs for BoxSets (Collections), Playlists, Folder libraries, or if we are deep linking into a subview
        if (
            collectionType === 'boxsets' ||
            collectionType === 'playlists' ||
            this.state.isFolderLibrary ||
            this._isSubView()
        ) {
            if (tabsContainer) {
                tabsContainer.style.display = 'none';
                tabsContainer.innerHTML = '';
            }
            focusManager.unregister('library-tabs');
            return;
        }

        if (tabsContainer) tabsContainer.style.display = '';

        // Define tabs based on collection type
        let tabs = [];

        if (this.state.isGameLibrary || collectionType === 'games') {
            tabs = [
                { id: 'Items', label: 'Games' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'Genres', label: 'Genres' }
            ];
        } else if (collectionType === 'books') {
            tabs = [
                { id: 'Items', label: 'Books' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'Genres', label: 'Genres' }
            ];
        } else if (collectionType === 'tvshows') {
            tabs = [
                { id: 'Items', label: 'TypeOptionPluralSeries' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'Upcoming', label: 'TabUpcoming' },
                { id: 'Genres', label: 'Genres' },
                { id: 'Networks', label: 'TabNetworks' },
                { id: 'Episodes', label: 'Episodes' }
            ];
        } else if (collectionType === 'movies') {
            tabs = [
                { id: 'Items', label: 'Movies' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'Favorites', label: 'Favorites' }, // TODO: Filter logic?
                { id: 'Collections', label: 'Collections' },
                { id: 'Genres', label: 'Genres' }
            ];
        } else if (collectionType === 'music') {
            tabs = [
                { id: 'Albums', label: 'Albums' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'AlbumArtists', label: 'AlbumArtists' },
                { id: 'Artists', label: 'Artists' },
                { id: 'Playlists', label: 'Playlists' },
                { id: 'Songs', label: 'Songs' },
                { id: 'MusicGenres', label: 'Genres' }
            ];
        } else if (collectionType === 'homevideos' || collectionType === 'photos') {
            tabs = [
                { id: 'Folders', label: 'Folders' },
                { id: 'Photos', label: 'Photos' },
                { id: 'PhotoAlbums', label: 'PhotoAlbums' },
                { id: 'Videos', label: 'Videos' }
            ];
        } else if (collectionType === 'musicvideos') {
            tabs = [
                { id: 'Items', label: 'MusicVideos' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'Genres', label: 'Genres' },
                { id: 'Folders', label: 'Folders' }
            ];
        } else {
            // Generic fallback (Generic Folders, Music Videos, etc.)
            tabs = [
                { id: 'Items', label: 'Folders' },
                { id: 'Suggestions', label: 'Suggestions' },
                { id: 'Genres', label: 'Genres' }
            ];
        }

        // If the current viewType is not in the generated tabs, and we are not in a subview,
        // default to the first tab to ensure correct rendering and API calls.
        if (!tabs.some((t) => t.id === this.state.viewType) && !this._isSubView()) {
            this.state.viewType = tabs[0].id;
        }

        if (!tabsContainer) return;

        tabsContainer.innerHTML = tabs
            .map(
                (tab) => `
            <button class="tab-btn ${this.state.viewType === tab.id ? 'active' : ''}" 
                    data-type="${tab.id}" 
                    tabindex="0"
                    data-i18n="${tab.label}">${i18n.t(tab.label)}</button>
        `
            )
            .join('');

        // Re-register focus to capture new buttons
        focusManager.register('library-tabs', this.$('#library-tabs'), {
            orientation: 'horizontal',
            leaveUp: null, // Top of content
            leaveDown: 'library-controls',
            leaveLeft: 'sidebar',
            enterTo: 'active-element', // Focus active tab
            scrollOffsetTop: 400 // Large offset to ensure full top visibility
        });
    },

    async _handleTabClick(e) {
        const btn = e.target.closest('.tab-btn');
        if (!btn) return;

        const newType = btn.dataset.type;
        if (newType === this.state.viewType) return;

        this.state.viewType = newType;
        this.state.startIndex = 0; // Reset pagination
        this.state.nameStartsWith = null; // Reset Alpha Picker

        // --------------------------------------------------------------------
        // SYNC IN-MEMORY ROUTE PARAMS FOR TAB SWITCH
        // --------------------------------------------------------------------
        // Reset page offset and letter jump parameters from the previous tab.
        // Track the active tab in params so subsequent page requests inherit it.
        // --------------------------------------------------------------------
        if (this.params.page) {
            delete this.params.page;
        }
        if (this.params.char) {
            delete this.params.char;
        }
        if (this.params.filters) {
            delete this.params.filters;
        }
        if (newType && newType !== 'Items') {
            this.params.tab = newType;
        } else {
            delete this.params.tab;
            delete this.params.viewType;
        }

        // Rehydrate view mode and grid column preferences for the selected tab
        this._loadPersistedViewMode();

        // CRITICAL: Clear sub-view parameters when switching top-level tabs
        // This prevents _isSubView() from erroneously hiding tabs or filtering results
        const subViewParams = ['genreId', 'studioId', 'personId', 'tagName', 'year'];
        let hasChanges = false;

        subViewParams.forEach((p) => {
            if (this.params[p]) {
                delete this.params[p];
                hasChanges = true;
            }
        });

        // Sync URL to new top-level tab state if we escaped a sub-view
        if (hasChanges) {
            log.info(`Cleared sub-view parameters for tab switch: ${newType}`);
            const query = newType && newType !== 'Items' ? `?tab=${encodeURIComponent(newType)}` : '';
            router.navigate(`/library/${this.state.libraryId}${query}`, { silent: true, replace: true });
        }

        // Update UI Tabs
        this.$('.tab-btn.active')?.classList.remove('active');
        btn.classList.add('active');

        // Render Alpha Picker state (show/hide)
        this._renderAlphaPicker();
        // Bridge focus chain immediately (before loading) to prevent lost focus
        this._updateHeaderVisibility();

        // Reload Items
        await this._loadItems();
    }
};
