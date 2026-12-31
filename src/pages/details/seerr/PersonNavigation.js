import { registerPersonGrids, registerSwitcher } from '../person/PersonGrids.js';
import { rememberCard } from '../shared/CardFocus.js';
import { router } from '../../../core/Router.js';

export const PersonNavigation = {
    _setupFocus() {
        registerSwitcher(this, null);
    },

    _registerWorkSections() {
        registerPersonGrids(this, ['appearances', 'crew']);
    },

    _saveStateAndNavigate(sectionId, card) {
        const cardId = card.dataset.itemId || card.getAttribute('data-id');
        if (!cardId) return;

        rememberCard(this, cardId, sectionId);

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
    }
};
