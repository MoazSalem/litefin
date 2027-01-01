import { focusManager } from '../../ui/FocusManager.js';
import { layoutManager } from '../../ui/LayoutManager.js';

export const LibraryHeader = {
    /**
     * Update visibility of header elements (controls, alpha picker)
     * and patch the focus chain to bridge the gaps.
     */
    _updateHeaderVisibility() {
        const collectionType = this.state.libraryInfo?.CollectionType;
        const viewType = this.state.viewType;

        const isSeerr = collectionType === 'seerr' || this.state.libraryId === 'seerr';

        // Condition: only show for Movies (Items), TV Shows (Items), Episodes, music grid views, and Seerr
        const isMovieMain = collectionType === 'movies' && viewType === 'Items';
        const isTVMain = collectionType === 'tvshows' && viewType === 'Items';
        const isEpisodes = viewType === 'Episodes';
        const isMusicMain =
            collectionType === 'music' &&
            (viewType === 'Albums' ||
                viewType === 'Artists' ||
                viewType === 'AlbumArtists' ||
                viewType === 'Songs' ||
                viewType === 'Playlists');

        const isCollections = (collectionType === 'boxsets' || collectionType === 'playlists') && viewType === 'Items';

        // Home Videos, Music Videos, and Photos often use 'Folders' or 'Videos' or 'Photos' viewType
        const isFolderLikeMain =
            (collectionType === 'homevideos' || collectionType === 'musicvideos' || collectionType === 'photos') &&
            (viewType === 'Folders' || viewType === 'Videos' || viewType === 'Photos' || viewType === 'Items');

        const isFolderMain =
            (this.state.isFolderLibrary || collectionType === 'folders') &&
            (viewType === 'Items' || viewType === 'Folders');

        const shouldShow =
            isSeerr ||
            isMovieMain ||
            isTVMain ||
            isEpisodes ||
            isMusicMain ||
            isCollections ||
            isFolderMain ||
            isFolderLikeMain;

        const isSubView = this._isSubView();
        const isSubFolder = this.state.isSubFolder;

        // Controls should be visible in main views, sub-views (Genre/Person), Seerr, or sub-folders
        const isControlsVisible = shouldShow || isSubView || isSubFolder;
        // Alpha Picker is hidden for Seerr
        const isAlphaVisible = !isSeerr && (shouldShow || isSubView || isSubFolder);

        const isCollectionsLike = collectionType === 'boxsets' || collectionType === 'playlists';
        const isTabsVisible = !isSeerr && !isCollectionsLike && !isSubView;

        const controls = this.$('#library-controls');
        const controlsRow = this.$('.library-controls-row');
        const alphaPicker = this.$('#alpha-picker-container');
        const tabsContainer = this.$('#library-tabs');
        const shuffleBtn = this.$('#btn-shuffle');
        const filterBtn = this.$('#btn-filter');
        const sortBtn = this.$('#btn-sort');
        const isStudioOrNetwork =
            this.params.seerrType === 'studio' ||
            this.params.seerrType === 'network' ||
            !!this.params.studioId ||
            !!this.params.networkId;

        if (controlsRow) controlsRow.style.display = isControlsVisible ? 'flex' : 'none';
        if (controls) controls.style.display = isControlsVisible ? 'flex' : 'none';
        if (alphaPicker) alphaPicker.style.display = isAlphaVisible ? 'flex' : 'none';
        if (tabsContainer) tabsContainer.style.display = isTabsVisible ? 'flex' : 'none';
        if (shuffleBtn) shuffleBtn.style.display = isSeerr ? 'none' : '';
        if (filterBtn) filterBtn.style.display = isSeerr && isStudioOrNetwork ? 'none' : '';
        if (sortBtn) sortBtn.style.display = isSeerr && isStudioOrNetwork ? 'none' : '';

        // 1. Configure Tabs (if visible)
        if (tabsContainer && isTabsVisible) {
            let nextTarget = 'library-grid';
            if (isControlsVisible) nextTarget = 'library-controls';
            else if (
                viewType === 'Genres' ||
                viewType === 'MusicGenres' ||
                viewType === 'Suggestions' ||
                viewType === 'Upcoming'
            )
                nextTarget = 'row-0';

            const tabsConfig = focusManager.getSectionConfig('library-tabs');
            if (tabsConfig) {
                this.registerFocusSection('library-tabs', tabsContainer, {
                    ...tabsConfig,
                    leaveDown: nextTarget
                });
            }
        }

        // Check active alphabet selector layout placement
        const isRightPosHeader = layoutManager.getAlphaPickerPosition() === 'right';

        // 2. Configure Controls (if visible)
        if (controls && isControlsVisible) {
            const controlsConfig = focusManager.getSectionConfig('library-controls');
            if (controlsConfig) {
                // When alpha is on the right, controls jump directly DOWN to grid/rows
                let controlsLeaveDown = 'library-grid';
                if (!isRightPosHeader && isAlphaVisible) {
                    controlsLeaveDown = 'alpha-picker';
                } else if (
                    viewType === 'Genres' ||
                    viewType === 'MusicGenres' ||
                    viewType === 'Suggestions' ||
                    viewType === 'Upcoming'
                ) {
                    controlsLeaveDown = 'row-0';
                }

                this.registerFocusSection('library-controls', controls, {
                    ...controlsConfig,
                    leaveUp: isTabsVisible ? 'library-tabs' : 'sidebar', // sidebar if top
                    leaveDown: controlsLeaveDown,
                    leaveRight: isRightPosHeader && isAlphaVisible ? 'alpha-picker' : null
                });
            }
        }

        // 3. Configure Alpha Picker (if visible)
        if (alphaPicker && isAlphaVisible) {
            const alphaConfig = focusManager.getSectionConfig('alpha-picker');
            if (alphaConfig) {
                let alphaLeaveDown = 'library-grid';
                if (
                    viewType === 'Genres' ||
                    viewType === 'MusicGenres' ||
                    viewType === 'Suggestions' ||
                    viewType === 'Upcoming'
                ) {
                    alphaLeaveDown = 'row-0';
                }

                if (isRightPosHeader) {
                    // Vertical right side configuration: Left jumps to grid, Up jumps to controls
                    this.registerFocusSection('alpha-picker', alphaPicker, {
                        ...alphaConfig,
                        orientation: 'vertical',
                        leaveUp: isControlsVisible ? 'library-controls' : isTabsVisible ? 'library-tabs' : 'sidebar',
                        leaveDown: null,
                        leaveLeft: alphaLeaveDown,
                        leaveRight: null
                    });
                } else {
                    // Standard horizontal header configuration
                    this.registerFocusSection('alpha-picker', alphaPicker, {
                        ...alphaConfig,
                        orientation: 'horizontal',
                        leaveUp: isControlsVisible ? 'library-controls' : isTabsVisible ? 'library-tabs' : 'sidebar',
                        leaveDown: alphaLeaveDown,
                        leaveLeft: 'sidebar',
                        leaveRight: null
                    });
                }
            }
        }

        // 4. Configure Grid (always present, but visibility varies)
        const gridConfig = focusManager.getSectionConfig('library-grid');
        if (gridConfig) {
            let gridLeaveUp = 'sidebar'; // Fallback to sidebar if isolated
            if (!isRightPosHeader && isAlphaVisible) gridLeaveUp = 'alpha-picker';
            else if (isControlsVisible) gridLeaveUp = 'library-controls';
            else if (isTabsVisible) gridLeaveUp = 'library-tabs';

            this.registerFocusSection('library-grid', this.$('#library-grid'), {
                ...gridConfig,
                leaveUp: gridLeaveUp,
                leaveDown:
                    this.state.isInfinite && this.state.items.length < this.state.totalRecordCount
                        ? null
                        : this.state.isInfinite
                          ? null
                          : gridConfig.leaveDown || 'library-pagination',
                leaveRight: isRightPosHeader && isAlphaVisible ? 'alpha-picker' : null
            });

            // Re-register pagination here too — ensures it's always wired
            // in case the state-restore path runs without a full _renderGrid call.
            this.registerFocusSection('library-pagination', this.$('#library-pagination'), {
                orientation: 'horizontal',
                leaveUp: 'library-grid',
                leaveLeft: 'sidebar',
                selector: 'button:not(:disabled)',
                enterTo: 'default-element'
            });
        }
    }
};
