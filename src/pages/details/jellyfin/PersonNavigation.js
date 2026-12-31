import { registerPersonGrids, registerSwitcher } from '../person/PersonGrids.js';
import { rememberCard } from '../shared/CardFocus.js';
import { router } from '../../../core/Router.js';

function registerActions(page, leaveUp, leaveDown, initial = false) {
    const actions = page.$('#person-fav-actions');
    if (actions || initial) {
        page.registerFocusSection('person-fav-actions', actions, {
            orientation: 'horizontal',
            leaveUp,
            leaveDown,
            leaveLeft: 'sidebar',
            scrollOffsetTop: 50
        });
    }
}

export const PersonNavigation = {
    _setupFocus() {
        registerActions(this, null, 'person-tab-switcher', true);
        registerSwitcher(this, 'person-fav-actions');
    },

    _registerArtistSections() {
        registerPersonGrids(this, ['albums', 'songs'], {
            actions: (up, down) => registerActions(this, up, down),
            switcher: false,
            moreButtons: true
        });
    },

    _registerWorkSections() {
        registerPersonGrids(this, ['appearances', 'episodes'], {
            actions: (up, down) => registerActions(this, up, down),
            moreButtons: true
        });
    },

    _saveStateAndNavigate(sectionId, card) {
        if (!card.dataset.itemId) return;

        rememberCard(this, card.dataset.itemId, sectionId, this._selectedFilter);

        router.navigate(`/details/${card.dataset.itemId}`);
    }
};
