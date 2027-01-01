import { api } from '../../../api/index.js';
import { i18n } from '../../../utils/i18n.js';

export const MusicSuggestions = {
    _requestMusicSuggestions() {
        return Promise.all([
            api
                .getLatestItems(this.state.libraryId, { Limit: 12, IncludeItemTypes: 'MusicAlbum' })
                .catch(() => []),
            api.getResumeAudio({ Limit: 12 }).catch(() => ({ Items: [] })),
            api
                .getItems({
                    ParentId: this.state.libraryId,
                    IsFavorite: true,
                    SortBy: 'Random',
                    Limit: 12,
                    Recursive: true,
                    IncludeItemTypes: 'MusicArtist,Artist'
                })
                .catch(() => ({ Items: [] })),
            api.getRecentlyPlayedAudio(this.state.libraryId, 12).catch(() => ({ Items: [] })),
            api.getFrequentlyPlayedAudio(this.state.libraryId, 12).catch(() => ({ Items: [] }))
        ]);
    },

    _appendMusicSuggestions(rows, [latest, resume, favorites, recentlyPlayed, frequentlyPlayed]) {
        if (latest && latest.length > 0) {
            rows.push({
                title: i18n.t('HeaderRecentlyAdded'),
                items: latest,
                cardType: 'square',
                contextType: 'music'
            });
        }
        if (recentlyPlayed.Items && recentlyPlayed.Items.length > 0) {
            rows.push({
                title: i18n.t('HeaderRecentlyPlayed'),
                items: recentlyPlayed.Items,
                cardType: 'square',
                contextType: 'music'
            });
        }
        if (frequentlyPlayed.Items && frequentlyPlayed.Items.length > 0) {
            rows.push({
                title: i18n.t('HeaderFrequentlyPlayed'),
                items: frequentlyPlayed.Items,
                cardType: 'square',
                contextType: 'music'
            });
        }
        if (resume.Items && resume.Items.length > 0) {
            rows.push({
                title: i18n.t('HeaderResume'),
                items: resume.Items,
                isLandscape: true, // Show audio items similarly to resume
                cardType: 'backdrop',
                contextType: 'resume'
            });
        }
        if (favorites.Items && favorites.Items.length > 0) {
            rows.push({
                title: i18n.t('Artists'),
                items: favorites.Items,
                cardType: 'square',
                contextType: 'library'
            });
        }
    },

    _requestMusicVideoSuggestions() {
        return Promise.all([
            api
                .getLatestItems(this.state.libraryId, { Limit: 12, IncludeItemTypes: 'MusicVideo' })
                .catch(() => []),
            api
                .getItems({
                    ParentId: this.state.libraryId,
                    SortBy: 'DatePlayed',
                    SortOrder: 'Descending',
                    Limit: 12,
                    Recursive: true,
                    IncludeItemTypes: 'MusicVideo',
                    Filters: 'IsPlayed'
                })
                .catch(() => ({ Items: [] })),
            api
                .getItems({
                    ParentId: this.state.libraryId,
                    SortBy: 'PlayCount',
                    SortOrder: 'Descending',
                    Limit: 12,
                    Recursive: true,
                    IncludeItemTypes: 'MusicVideo',
                    Filters: 'IsPlayed'
                })
                .catch(() => ({ Items: [] }))
        ]);
    },

    _appendMusicVideoSuggestions(rows, [latest, recentlyPlayed, frequentlyPlayed]) {
        if (latest && latest.length > 0) {
            rows.push({
                title: i18n.t('HeaderRecentlyAdded'),
                items: latest,
                isLandscape: true,
                cardType: 'backdrop',
                contextType: 'library'
            });
        }
        if (recentlyPlayed.Items && recentlyPlayed.Items.length > 0) {
            rows.push({
                title: i18n.t('HeaderRecentlyPlayed'),
                items: recentlyPlayed.Items,
                isLandscape: true,
                cardType: 'backdrop',
                contextType: 'library'
            });
        }
        if (frequentlyPlayed.Items && frequentlyPlayed.Items.length > 0) {
            rows.push({
                title: i18n.t('HeaderFrequentlyPlayed'),
                items: frequentlyPlayed.Items,
                isLandscape: true,
                cardType: 'backdrop',
                contextType: 'library'
            });
        }
    }
};
