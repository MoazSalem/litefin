import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { storage } from '../../../utils/StorageService.js';

export const SortModal = {
    _handleSort() {
        const isSeerr = this.state.libraryId === 'seerr' || this.state.libraryInfo?.CollectionType === 'seerr';

        if (isSeerr) {
            const rawMediaType = this.params.mediaType || (this.params.seerrType === 'network' ? 'tv' : 'movie');
            const isTv = rawMediaType === 'tv' || rawMediaType === 'series' || rawMediaType === 'tvshows';

            const sortOptions = isTv
                ? [
                      { label: 'OptionPopularity', fallback: 'Popularity', value: 'popularity' },
                      { label: 'OptionFirstAirDate', fallback: 'First Air Date', value: 'first_air_date' },
                      { label: 'OptionTmdbRating', fallback: 'TMDB Rating', value: 'vote_average' },
                      { label: 'OptionTitle', fallback: 'Title (A-Z)', value: 'original_title' }
                  ]
                : [
                      { label: 'OptionPopularity', fallback: 'Popularity', value: 'popularity' },
                      { label: 'OptionReleaseDate', fallback: 'Release Date', value: 'release_date' },
                      { label: 'OptionTmdbRating', fallback: 'TMDB Rating', value: 'vote_average' },
                      { label: 'OptionTitle', fallback: 'Title (A-Z)', value: 'original_title' }
                  ];

            const orderOptions = [
                { label: 'Descending', fallback: 'Descending', value: 'Descending' },
                { label: 'Ascending', fallback: 'Ascending', value: 'Ascending' }
            ];

            this._renderSortModal(sortOptions, orderOptions);
            return;
        }

        // Define Order Options (Common)
        const orderOptions = [
            { label: 'Ascending', value: 'Ascending' },
            { label: 'Descending', value: 'Descending' }
        ];

        let sortOptions = [];
        const isTv = this.state.libraryInfo?.CollectionType === 'tvshows';

        if (isTv) {
            // TV Show Specific Options
            sortOptions = [
                { label: 'Name', value: 'SortName' },
                { label: 'OptionRandom', value: 'Random' },
                { label: 'CommunityRating', value: 'CommunityRating,SortName' },
                { label: 'OptionDateShowAdded', value: 'DateCreated,SortName' },
                { label: 'OptionDateEpisodeAdded', value: 'DateLastContentAdded,SortName' },
                { label: 'OptionDatePlayed', value: 'SeriesDatePlayed,SortName' },
                { label: 'OptionParentalRating', value: 'OfficialRating,SortName' },
                { label: 'OptionReleaseDate', value: 'PremiereDate,SortName' }
            ];
        } else if (this.state.libraryInfo?.CollectionType === 'music') {
            // Music Specific Options
            sortOptions = [
                { label: 'Name', value: 'SortName' },
                { label: 'OptionRandom', value: 'Random' },
                { label: 'Artist', value: 'Artist,SortName' },
                { label: 'Album', value: 'Album,SortName' },
                { label: 'OptionPlayCount', value: 'PlayCount,SortName' },
                { label: 'CommunityRating', value: 'CommunityRating,SortName' },
                { label: 'OptionDateAdded', value: 'DateCreated,SortName' },
                { label: 'OptionDatePlayed', value: 'DatePlayed,SortName' },
                { label: 'OptionReleaseDate', value: 'ProductionYear,PremiereDate,SortName' },
                { label: 'Runtime', value: 'Runtime,SortName' }
            ];
        } else {
            // Standard / Movie Options
            sortOptions = [
                { label: 'Name', value: 'SortName' },
                { label: 'OptionRandom', value: 'Random' },
                { label: 'CommunityRating', value: 'CommunityRating,SortName' },
                { label: 'CriticRating', value: 'OptionCriticRating,SortName' },
                { label: 'OptionDateAdded', value: 'DateCreated,SortName' },
                { label: 'OptionDatePlayed', value: 'DatePlayed,SortName' },
                { label: 'OptionParentalRating', value: 'OfficialRating,SortName' },
                { label: 'OptionPlayCount', value: 'PlayCount,SortName' },
                { label: 'OptionReleaseDate', value: 'ProductionYear,PremiereDate,SortName' },
                { label: 'Runtime', value: 'Runtime,SortName' }
            ];
        }

        this._renderSortModal(sortOptions, orderOptions);
    },

    _renderSortModal(sortOptions, orderOptions) {
        const overlay = this.$('#modal-overlay');
        if (!overlay) return;

        // Store focus context
        this._prevFocus = focusManager.getFocused();
        this._prevSection = focusManager.getActiveSection();

        // Current state
        const currentSort = this.state.sortBy;
        const currentOrder = this.state.sortOrder;

        overlay.innerHTML = `
            <div class="library-modal sort-modal">
                <div class="sort-columns">
                    <!-- Sort By Column -->
                    <div class="sort-column" id="sort-by-col">
                        <h2 class="modal-title" data-i18n="HeaderSortBy">${i18n.t('HeaderSortBy')}</h2>
                        <div class="modal-options">
                            ${sortOptions
                                .map(
                                    (opt) => `
                                <button class="modal-option-btn radio-btn ${opt.value === currentSort ? 'selected' : ''}" 
                                        data-type="sort" 
                                        data-value="${opt.value}"
                                        tabindex="0">
                                    <div class="radio-icon"></div>
                                    <span data-i18n="${opt.label}">${i18n.t(opt.label) || opt.fallback || opt.label}</span>
                                </button>
                            `
                                )
                                .join('')}
                        </div>
                    </div>

                    <!-- Sort Order Column -->
                    <div class="sort-column" id="sort-order-col">
                        <h2 class="modal-title" data-i18n="HeaderSortOrder">${i18n.t('HeaderSortOrder')}</h2>
                        <div class="modal-options">
                            ${orderOptions
                                .map(
                                    (opt) => `
                                <button class="modal-option-btn radio-btn ${opt.value === currentOrder ? 'selected' : ''}" 
                                        data-type="order" 
                                        data-value="${opt.value}"
                                        tabindex="0">
                                    <div class="radio-icon"></div>
                                    <span data-i18n="${opt.label}">${i18n.t(opt.label) || opt.fallback || opt.label}</span>
                                </button>
                            `
                                )
                                .join('')}
                        </div>
                    </div>
                </div>

                <div class="modal-actions-library">
                    <button class="modal-action-btn close" id="btn-sort-close" data-i18n="ButtonClose">${i18n.t('ButtonClose')}</button>
                    <button class="modal-action-btn apply" id="btn-sort-apply" data-i18n="ButtonApply">${i18n.t('ButtonApply')}</button>
                </div>
            </div>
        `;

        overlay.classList.remove('hidden'); // Ensure it's not display:none
        overlay.classList.add('visible');
        overlay.setAttribute('aria-hidden', 'false');

        // Trap focus
        this._prevFocus = focusManager.getFocused();
        this._prevSection = focusManager.getActiveSection();

        // Local temporary state for the modal
        let tempSortBy = currentSort;
        let tempSortOrder = currentOrder;

        // Event Handling
        const handleSelection = (type, value) => {
            if (type === 'sort') {
                tempSortBy = value;
            } else if (type === 'order') {
                tempSortOrder = value;
            }

            // Update UI classes manually to show selection
            const colId = type === 'sort' ? '#sort-by-col' : '#sort-order-col';
            const col = overlay.querySelector(colId);
            col.querySelectorAll('.modal-option-btn').forEach((btn) => {
                if (btn.dataset.value === value) btn.classList.add('selected');
                else btn.classList.remove('selected');
            });
        };

        // Bind Clicks
        overlay.querySelectorAll('.modal-option-btn').forEach((btn) => {
            btn.addEventListener('click', () => handleSelection(btn.dataset.type, btn.dataset.value));
        });

        this.$('#btn-sort-apply')?.addEventListener('click', async () => {
            // Commit the temporary state to the page state
            this.state.sortBy = tempSortBy;
            this.state.sortOrder = tempSortOrder;
            this.state.startIndex = 0;

            if (!this._isSubView()) {
                storage.setItem(`pref:library:sortBy:${this.state.libraryId}`, tempSortBy);
                storage.setItem(`pref:library:sortOrder:${this.state.libraryId}`, tempSortOrder);
            }

            // Explicitly trigger reload
            await this._loadItems();

            this._closeModal();
        });

        this.$('#btn-sort-close')?.addEventListener('click', () => {
            this._closeModal();
        });

        // Register Sections
        this.registerFocusSection('sort-by-col', overlay.querySelector('#sort-by-col'), {
            orientation: 'vertical',
            leaveUp: 'sort-actions',
            leaveLeft: 'sort-actions',
            leaveRight: 'sort-order-col',
            leaveDown: 'sort-actions'
        });

        this.registerFocusSection('sort-order-col', overlay.querySelector('#sort-order-col'), {
            orientation: 'vertical',
            leaveUp: 'sort-actions',
            leaveLeft: 'sort-by-col',
            leaveRight: 'sort-actions',
            leaveDown: 'sort-actions'
        });

        this.registerFocusSection('sort-actions', overlay.querySelector('.modal-actions-library'), {
            orientation: 'horizontal',
            onMove: (direction) => {
                if (direction === 'up') {
                    // Return to the previous section using MEMORY (not spatial)
                    const prev = focusManager.getPreviousSection();
                    if (prev && ['sort-by-col', 'sort-order-col'].includes(prev)) {
                        focusManager.setActiveSection(prev, true); // No fromElement = use memory
                        return true;
                    }
                } else if (direction === 'down') {
                    // Wrap to the top of the sort-by column
                    focusManager.setActiveSection('sort-by-col', true, null, { enterTo: 'first' });
                    return true;
                }
                return false;
            }
        });

        // Set initial focus
        setTimeout(() => {
            const selected =
                overlay.querySelector('#sort-by-col .selected') ||
                overlay.querySelector('#sort-by-col .modal-option-btn');
            if (selected) focusManager.focusElement(selected);
        }, 50);
    }
};
