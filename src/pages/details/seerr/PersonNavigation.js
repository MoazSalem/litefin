import { router } from '../../../core/Router.js';
import { storage } from '../../../utils/StorageService.js';
import { state } from '../../../core/StateManager.js';

export const PersonNavigation = {
    /**
     * Registers vertical spatial navigation sections between Tab Switcher and Works Grids.
     */
    _registerWorkSections() {
        const sectionOrder = ['appearances', 'crew'];
        const activeTypes = sectionOrder.filter((type) => this._grids[type]);

        // Register Tab Switcher Section
        const switcherEl = this.$('#person-tab-switcher');
        const seeMoreEl = this.$('.see-more-btn');
        const leaveUpTarget = seeMoreEl && seeMoreEl.style.display !== 'none' ? 'person-see-more' : null;
        const firstGridZone = activeTypes.length > 0 ? `person-${activeTypes[0]}-items` : null;

        if (switcherEl) {
            this.registerFocusSection('person-tab-switcher', switcherEl, {
                orientation: 'horizontal',
                leaveUp: leaveUpTarget,
                leaveDown: firstGridZone,
                leaveLeft: 'sidebar'
            });
        }

        if (activeTypes.length === 0) return;

        // Register spatial navigation for each active grid
        activeTypes.forEach((type, index) => {
            const gridComp = this._grids[type];
            const baseId = gridComp.id; // 'person-appearances' or 'person-crew'
            const gridZone = `${baseId}-items`;

            const prevType = index > 0 ? activeTypes[index - 1] : null;
            const nextType = index < activeTypes.length - 1 ? activeTypes[index + 1] : null;

            // Upward boundary: previous grid or Tab Switcher
            const gridLeaveUp = prevType ? `person-${prevType}-items` : 'person-tab-switcher';
            // Downward boundary: next grid or null
            const gridLeaveDown = nextType ? `person-${nextType}-items` : null;

            const gridContainer = this.$(`#${gridZone}`);
            if (gridContainer) {
                this.registerFocusSection(gridZone, gridContainer, {
                    orientation: 'grid',
                    leaveUp: gridLeaveUp,
                    leaveDown: gridLeaveDown,
                    leaveLeft: 'sidebar'
                });
            }
        });
    },

    /**
     * Handles card click by saving focus state and navigating to SeerrDetailsPage.
     */
    _saveStateAndNavigate(sectionId, card) {
        const cardId = card.dataset.itemId || card.getAttribute('data-id');
        if (!cardId) return;

        const stateKey = `seerr:person:lastFocusedItem:${this._personId}`;
        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
            state.set(stateKey, {
                itemId: cardId,
                sectionId: sectionId
            });
        }

        // Search stored credits for the source item model
        const cleanCardTmdbId =
            card.dataset.tmdbId ||
            (typeof cardId === 'string' ? cardId.replace(/^tmdb-(?:movie|tv|person)-/, '') : cardId);
        const found =
            [...this._allCast, ...this._allCrew].find(
                (i) =>
                    String(i.id || i.Id || i._tmdbId) === String(cleanCardTmdbId) ||
                    String(i.Id) === String(cardId) ||
                    String(i.id) === String(cardId)
            ) || {};

        // Resolve clean media type: 'movie' | 'tv'
        let mediaType =
            card.dataset.mediaType ||
            found._mediaType ||
            found.mediaType ||
            found.media_type ||
            (card.dataset.type === 'Series' || found.Type === 'Series' ? 'tv' : 'movie');

        if (mediaType !== 'tv' && mediaType !== 'movie') {
            mediaType = card.dataset.type === 'Series' || found.Type === 'Series' ? 'tv' : 'movie';
        }

        // Resolve clean TMDB numeric ID
        const tmdbId = card.dataset.tmdbId || found._tmdbId || found.id || found.Id || cleanCardTmdbId;

        router.navigate(`/seerr/${mediaType}/${tmdbId}`);
    },

    /**
     * Initial focus section registration setup.
     */
    _setupFocus() {
        const switcherEl = this.$('#person-tab-switcher');
        if (switcherEl) {
            this.registerFocusSection('person-tab-switcher', switcherEl, {
                orientation: 'horizontal',
                leaveUp: null,
                leaveDown: null,
                leaveLeft: 'sidebar'
            });
        }
    }
};
