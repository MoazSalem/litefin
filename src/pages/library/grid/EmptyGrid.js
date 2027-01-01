import { focusManager } from '../../../ui/FocusManager.js';
import { layoutManager } from '../../../ui/LayoutManager.js';
import { i18n } from '../../../utils/i18n.js';
import { log } from '../LibraryConfig.js';

export const EmptyGrid = {
    _renderEmptyGrid(grid) {
        grid.innerHTML = '';
        this.$('#empty-state').classList.remove('hidden');
        this.$('#count-indicator').textContent = i18n.t('ItemCount', [0]);
        this.$('#pagination-info').textContent = '';

        // Check if controls should be visible (logic matched with _updateHeaderVisibility)
        const collectionType = this.state.libraryInfo?.CollectionType;
        const viewType = this.state.viewType;
        const isMovieMain = collectionType === 'movies' && viewType === 'Items';
        const isTVMain = collectionType === 'tvshows' && viewType === 'Items';
        const isMusicMain =
            collectionType === 'music' &&
            (viewType === 'Albums' ||
                viewType === 'Artists' ||
                viewType === 'AlbumArtists' ||
                viewType === 'Songs');
        const isCollections =
            (collectionType === 'boxsets' || collectionType === 'playlists') && viewType === 'Items';
        const isFolderMain = this.state.isFolderLibrary && viewType === 'Items';
        const isEpisodes = viewType === 'Episodes';
        // Do not show any header controls if we are deep linking to a specific genre/studio
        const shouldShowControls =
            isMovieMain ||
            isTVMain ||
            isMusicMain ||
            isEpisodes ||
            isCollections ||
            isFolderMain ||
            this._isSubView();

        const btnReset = this.$('#btn-reset-filters');
        if (btnReset) {
            btnReset.style.display = shouldShowControls ? '' : 'none';
        }

        const btnShuffle = this.$('#btn-shuffle');
        if (btnShuffle) {
            btnShuffle.style.display = shouldShowControls && !this._isSubView() ? '' : 'none';
        }

        if (shouldShowControls) {
            // Register Empty State Button for focus with position awareness
            const isRightPosEmpty = layoutManager.getAlphaPickerPosition() === 'right';
            focusManager.register('empty-state-btn', this.$('#empty-state'), {
                leaveUp: isRightPosEmpty ? 'library-controls' : 'alpha-picker',
                leaveLeft: 'sidebar',
                leaveRight: isRightPosEmpty && shouldShowControls ? 'alpha-picker' : null,
                selector: '#btn-reset-filters'
            });

            // Link Alpha Picker/Controls to Empty State Button
            const alphaConfig = focusManager.getSectionConfig('alpha-picker');
            if (alphaConfig) {
                focusManager.register('alpha-picker', this.$('#alpha-picker'), {
                    ...alphaConfig,
                    leaveDown: isRightPosEmpty ? null : 'empty-state-btn',
                    leaveLeft: isRightPosEmpty ? 'empty-state-btn' : 'sidebar'
                });
            }

            // Also update controls
            const controlsConfig = focusManager.getSectionConfig('library-controls');
            if (controlsConfig) {
                focusManager.register('library-controls', this.$('#library-controls'), {
                    ...controlsConfig,
                    leaveDown:
                        !shouldShowControls || this.$('#alpha-picker-container')?.style.display === 'none'
                            ? 'empty-state-btn'
                            : 'alpha-picker'
                });
            }

            // Check if we lost focus (e.g. was in grid)
            const currentFocus = document.activeElement;
            const focusesTabs = currentFocus && this.$('#library-tabs')?.contains(currentFocus);
            const focusesSidebar = currentFocus && document.getElementById('sidebar')?.contains(currentFocus);
            const hasValidFocus = focusesTabs || focusesSidebar;

            if (!hasValidFocus) {
                focusManager.setActiveSection('empty-state-btn');
            }
        } else {
            // Check if we lost focus (e.g. was in grid)
            const currentFocus = document.activeElement;
            const focusesTabs = currentFocus && this.$('#library-tabs')?.contains(currentFocus);
            const focusesSidebar = currentFocus && document.getElementById('sidebar')?.contains(currentFocus);
            // Also check if focusManager thinks we are in tabs (state persistence)
            const activeSection = focusManager.getActionSection();
            const isTabsActive = activeSection === 'library-tabs';

            const hasValidFocus = focusesTabs || focusesSidebar;

            if (!hasValidFocus) {
                // Try to restore focus to the active tab button
                const activeTabBtn = this.$(`.tab-btn[data-type="${this.state.viewType}"]`);
                if (
                    activeTabBtn &&
                    !this._isSubView() &&
                    (isTabsActive || !currentFocus || currentFocus === document.body)
                ) {
                    log.info('Restoring focus to active tab:', this.state.viewType);
                    focusManager.setActiveSection('library-tabs');
                    activeTabBtn.focus();
                } else if (this._isSubView() && (!currentFocus || currentFocus === document.body)) {
                    log.info('Sub-view empty loaded, focusing controls');
                    if (this.$('#library-controls')?.style.display !== 'none') {
                        focusManager.setActiveSection('library-controls');
                    } else {
                        focusManager.setActiveSection('sidebar');
                    }
                } else if (!this._isSubView()) {
                    // Fallback to Sidebar if we really lost context and not in a sub-view
                    log.info('Lost focus context, defaulting to sidebar');
                    focusManager.setActiveSection('sidebar');
                }
            }
        }
    }
};
