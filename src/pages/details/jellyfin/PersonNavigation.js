import { router } from '../../../core/Router.js';
import { storage } from '../../../utils/StorageService.js';
import { state } from '../../../core/StateManager.js';

export const PersonNavigation = {
    /**
     * Register focus sections for the artist's Albums and Songs grids.
     * Mirrors the pattern used by _registerWorkSections for actors.
     */
    _registerArtistSections() {
        const sectionOrder = ['albums', 'songs'];
        const activeTypes = sectionOrder.filter((type) => this._grids[type]);

        if (activeTypes.length === 0) return;

        const firstType = activeTypes[0];

        // Favorite button row — always at the top
        const favActionsEl = this.$('#person-fav-actions');
        if (favActionsEl) {
            // Dynamically check if the see more button is visible
            // to connect navigation properly and prevent focus trapping
            const seeMoreEl = this.$('.see-more-btn');
            const leaveUpTarget = seeMoreEl && seeMoreEl.style.display !== 'none' ? 'person-see-more' : null;

            this.registerFocusSection('person-fav-actions', favActionsEl, {
                orientation: 'horizontal',
                leaveUp: leaveUpTarget,
                leaveDown: `artist-${firstType}-items`,
                leaveLeft: 'sidebar',
                scrollOffsetTop: 50
            });
        }

        // Chain each grid section together vertically
        activeTypes.forEach((type, index) => {
            const gridComp = this._grids[type];
            const baseId = gridComp.id; // e.g. 'artist-albums'
            const gridZone = `${baseId}-items`;
            const btnZone = `${baseId}-btn-zone`;
            const btnId = `${baseId}-btn`;

            const btn = this.$(`#${btnId}`);
            const isButtonVisible = btn && btn.offsetParent !== null;

            const prevType = index > 0 ? activeTypes[index - 1] : null;
            const nextType = index < activeTypes.length - 1 ? activeTypes[index + 1] : null;

            // UP target: previous grid's button zone or grid zone, or fav actions if first
            let gridLeaveUp = 'person-fav-actions';
            if (prevType) {
                const prevComp = this._grids[prevType];
                const prevBtn = this.$(`#${prevComp.id}-btn`);
                gridLeaveUp =
                    prevBtn && prevBtn.offsetParent !== null ? `${prevComp.id}-btn-zone` : `${prevComp.id}-items`;
            }

            // DOWN target
            let gridLeaveDown = null;
            if (isButtonVisible) {
                gridLeaveDown = btnZone;
            } else if (nextType) {
                gridLeaveDown = `${this._grids[nextType].id}-items`;
            }

            const gridContainer = this.$(`#${gridZone}`);
            if (gridContainer) {
                this.registerFocusSection(gridZone, gridContainer, {
                    orientation: 'grid',
                    leaveUp: gridLeaveUp,
                    leaveDown: gridLeaveDown,
                    leaveLeft: 'sidebar'
                });
            }

            // Register 'See More' button zone if visible
            const btnContainer = btn?.parentElement;
            if (isButtonVisible && btnContainer) {
                this.registerFocusSection(btnZone, btnContainer, {
                    orientation: 'horizontal',
                    leaveUp: gridZone,
                    leaveDown: nextType ? `${this._grids[nextType].id}-items` : null,
                    leaveLeft: 'sidebar'
                });
            }
        });
    },

    /**
     * Registers vertical spatial navigation sections connecting the header action bar,
     */
    _registerWorkSections() {
        const sectionOrder = ['appearances', 'episodes'];
        const activeTypes = sectionOrder.filter((type) => this._grids[type]);

        // 1. Favorite Button Row
        const favActionsEl = this.$('#person-fav-actions');
        if (favActionsEl) {
            const seeMoreEl = this.$('.see-more-btn');
            const leaveUpTarget = seeMoreEl && seeMoreEl.style.display !== 'none' ? 'person-see-more' : null;

            this.registerFocusSection('person-fav-actions', favActionsEl, {
                orientation: 'horizontal',
                leaveUp: leaveUpTarget,
                leaveDown: 'person-tab-switcher',
                leaveLeft: 'sidebar',
                scrollOffsetTop: 50
            });
        }

        // 2. Tab Switcher Section
        const switcherEl = this.$('#person-tab-switcher');
        const firstGridZone = activeTypes.length > 0 ? `person-${activeTypes[0]}-items` : null;
        if (switcherEl) {
            this.registerFocusSection('person-tab-switcher', switcherEl, {
                orientation: 'horizontal',
                leaveUp: 'person-fav-actions',
                leaveDown: firstGridZone,
                leaveLeft: 'sidebar'
            });
        }

        if (activeTypes.length === 0) return;

        // 3. Register Each Grid
        activeTypes.forEach((type, index) => {
            const gridComp = this._grids[type];
            const baseId = gridComp.id; // e.g. 'person-appearances' or 'person-episodes'

            const gridZone = `${baseId}-items`;
            const btnZone = `${baseId}-btn-zone`;
            const btnId = `${baseId}-btn`;

            const gridContainer = this.$(`#${gridZone}`);
            const btn = this.$(`#${btnId}`);
            const btnContainer = btn?.parentElement;

            const isButtonVisible = btn && btn.offsetParent !== null;

            const prevType = index > 0 ? activeTypes[index - 1] : null;
            const nextType = index < activeTypes.length - 1 ? activeTypes[index + 1] : null;

            // UP target: previous grid's button or items, or tab switcher if first
            let gridLeaveUp = 'person-tab-switcher';
            if (prevType) {
                const prevComp = this._grids[prevType];
                const prevBaseId = prevComp.id;
                const prevBtn = this.$(`#${prevBaseId}-btn`);
                const prevBtnVisible = prevBtn && prevBtn.offsetParent !== null;

                if (prevBtnVisible) {
                    gridLeaveUp = `${prevBaseId}-btn-zone`;
                } else {
                    gridLeaveUp = `${prevBaseId}-items`;
                }
            }

            // DOWN target: own see more button, or next grid, or null
            let gridLeaveDown = null;
            if (isButtonVisible) {
                gridLeaveDown = btnZone;
            } else if (nextType) {
                gridLeaveDown = `${this._grids[nextType].id}-items`;
            }

            if (gridContainer) {
                this.registerFocusSection(gridZone, gridContainer, {
                    orientation: 'grid',
                    leaveUp: gridLeaveUp,
                    leaveDown: gridLeaveDown,
                    leaveLeft: 'sidebar'
                });
            }

            // Button Zone
            if (isButtonVisible && btnContainer) {
                const btnLeaveUp = gridZone;
                const btnLeaveDown = nextType ? `${this._grids[nextType].id}-items` : null;

                this.registerFocusSection(btnZone, btnContainer, {
                    orientation: 'horizontal',
                    leaveUp: btnLeaveUp,
                    leaveDown: btnLeaveDown,
                    leaveLeft: 'sidebar'
                });
            }
        });
    },

    _saveStateAndNavigate(sectionId, card) {
        if (!card.dataset.itemId) return;

        const stateKey = `person:lastFocusedItem:${this._personId}`;
        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
            state.set(stateKey, {
                itemId: card.dataset.itemId,
                sectionId: sectionId,
                filter: this._selectedFilter
            });
        }

        router.navigate(`/details/${card.dataset.itemId}`);
    },

    _setupFocus() {
        // Initial registration for state consistency
        this.registerFocusSection('person-fav-actions', this.$('#person-fav-actions'), {
            orientation: 'horizontal',
            leaveUp: null,
            leaveDown: 'person-tab-switcher',
            leaveLeft: 'sidebar',
            scrollOffsetTop: 50
        });

        const switcherEl = this.$('#person-tab-switcher');
        if (switcherEl) {
            this.registerFocusSection('person-tab-switcher', switcherEl, {
                orientation: 'horizontal',
                leaveUp: 'person-fav-actions',
                leaveDown: null,
                leaveLeft: 'sidebar'
            });
        }
    }
};
