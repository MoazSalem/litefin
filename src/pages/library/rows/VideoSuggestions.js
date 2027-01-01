import { api } from '../../../api/index.js';
import { i18n } from '../../../utils/i18n.js';
import { log } from '../LibraryConfig.js';

export const VideoSuggestions = {
    _requestVideoSuggestions(suggestionTypes) {
        // ------------------------------------------------------------------
        // 1. Continue Watching, Next Up, and Latest — parallel fetch
        //    Each is wrapped independently so a 404/400 on one still renders the others.
        // NOTE: getNextUp uses /Shows/NextUp which does NOT accept ParentId —
        //       it's a global TV endpoint. We omit ParentId to avoid 400 errors
        //       on Jellyfin servers that validate parameter compatibility.
        // ------------------------------------------------------------------
        return Promise.all([
            // Intentionally no ParentId here — resume items are user-global and
            // scoping by library forces the server to cross-reference all episodes
            // in the library, which is very slow on large TV libraries.
            api.getResumeItems({ Limit: 8 }).catch((e) => {
                log.warn('Failed to fetch resume items for Suggestions', e);
                return { Items: [] };
            }),
            api.getNextUp({ Limit: 8 }).catch((e) => {
                log.warn('Failed to fetch nextUp for Suggestions', e);
                return { Items: [] };
            }),
            api
                .getLatestItems(this.state.libraryId, { Limit: 8, IncludeItemTypes: suggestionTypes })
                .catch((e) => {
                    log.warn('Failed to fetch latest items for Suggestions', e);
                    return [];
                })
        ]);
    },

    _appendVideoSuggestions(rows, collectionType, resume, nextUp, latest) {
        if (resume.Items && resume.Items.length > 0) {
            rows.push({
                title: i18n.t('HeaderContinueWatching'),
                items: resume.Items,
                isLandscape: true,
                cardType: 'backdrop',
                contextType: 'resume'
            });
        }
        if (nextUp.Items && nextUp.Items.length > 0) {
            rows.push({
                title: i18n.t('NextUp'),
                items: nextUp.Items,
                isLandscape: true,
                cardType: 'backdrop',
                contextType: 'nextUp'
            });
        }
        if (latest && latest.length > 0) {
            let header = 'HeaderRecentlyAdded';
            if (collectionType === 'tvshows') {
                header = 'HeaderLatestEpisodes';
            } else if (collectionType === 'movies') {
                header = 'HeaderLatestMovies';
            } else if (collectionType === 'music') {
                header = 'HeaderLatestMusic';
            }
            rows.push({ title: i18n.t(header), items: latest, contextType: 'suggestion' });
        }
    },

    _showSuggestionRows(rows, capturedViewType, collectionType) {
        if (this.state.viewType !== capturedViewType) {
            if (collectionType !== 'musicvideos') {
                log.info('Suggestions fetch finished but user switched tabs. Aborting render.');
            }
            return;
        }
        this.state.items = rows;
        this._renderHorizontalRows(this.state.items);
        this._updatePaginationUI();
    }
};
