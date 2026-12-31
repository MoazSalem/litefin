import { router } from '../../../../core/Router.js';
import { storage } from '../../../../utils/StorageService.js';

export const PeopleRows = {
    _renderPeople() {
        this._renderVirtualRow({
            sectionId: 'people-section',
            listId: 'people-row',
            items: this._people,
            isLandscape: false,
            cardType: 'person',
            renderCard: (person) => this._renderMediaCard(person, false, 'person'),
            focusSectionName: 'details-people',
            onClick: (card) => {
                if (card.dataset.itemId) router.navigate(`/person/${card.dataset.itemId}`);
            }
        });
    },

    async _loadGuestStars() {
        // Guest stars are usually included in the episode's People array with Type 'GuestStar' or 'Guest'
        // or just 'Actor' but specific to the episode.
        // In many setups, if they aren't 'Director' or 'Writer' or 'Producer', they are actors.
        const guestStars = (this._item.People || []).filter((p) => p.Type === 'GuestStar' || p.Role === 'Guest Star');
        const hideCast = storage.getItem('pref:hideCastSection') === 'true';

        if (guestStars.length > 0 && !hideCast) {
            this._renderGuestStars(guestStars);
        } else if (hideCast) {
            const guestStarsSection = this.$('#guest-stars-section');
            if (guestStarsSection) guestStarsSection.classList.add('hidden');
        }
    },

    _renderGuestStars(people) {
        this._renderVirtualRow({
            sectionId: 'guest-stars-section',
            listId: 'guest-stars-row',
            items: people,
            isLandscape: false,
            cardType: 'person',
            renderCard: (p) => this._renderMediaCard(p, false, 'person'),
            focusSectionName: 'guest-stars-section',
            onClick: (card) => {
                if (card.dataset.itemId) router.navigate(`/person/${card.dataset.itemId}`);
            }
        });
    }
};
