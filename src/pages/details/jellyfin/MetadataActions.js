import { api } from '../../../api/index.js';
import { router } from '../../../core/Router.js';
import { state } from '../../../core/StateManager.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('DetailsPage');

export const MetadataActions = {
    async _handleMetaClick(element) {
        const type = element.dataset.type;
        const id = element.dataset.id;
        const name = element.dataset.name || element.dataset.value;

        let libraryId = this._item.LibraryId || state.get('activeLibraryId');

        if (!libraryId) {
            // For items opened from the Home screen or via deep links, LibraryId might be missing.
            // The most robust way to find the true root library is to check the user's views.
            try {
                log.info(`Resolving true Library ID for Type="${this._item.Type}" via getUserViews...`);
                const views = await api.getUserViews();
                const items = views?.Items || [];

                let targetCollectionType = null;
                const type = this._item.Type;

                if (['Audio', 'MusicAlbum', 'MusicArtist', 'MusicGenre'].includes(type) || this._item.AlbumId) {
                    targetCollectionType = 'music';
                } else if (['Series', 'Season', 'Episode', 'TvChannel'].includes(type) || this._item.SeriesId) {
                    targetCollectionType = 'tvshows';
                } else if (['Movie', 'BoxSet', 'Video'].includes(type)) {
                    targetCollectionType = 'movies';
                }

                if (targetCollectionType) {
                    const view = items.find((v) => v.CollectionType === targetCollectionType);
                    if (view) {
                        libraryId = view.Id;
                        log.info(`Resolved ${targetCollectionType} Library correctly: ${libraryId} (${view.Name})`);
                    }
                }

                // If still not found, fallback to ParentId
                libraryId = libraryId || this._item.ParentId;

                // Cache it
                this._item.LibraryId = libraryId;
            } catch (err) {
                log.error('Failed to resolve LibraryId via views', err);
                libraryId = this._item.ParentId;
            }
        }

        // Fallback to ParentId for top-level items like Movies or standalone Series
        // (where ParentId IS the LibraryId).
        libraryId = libraryId || this._item.ParentId;

        if (!libraryId) {
            log.warn('Could not determine LibraryId for item', this._item);
            return;
        }

        log.info(`Navigating to ${type} -> ${name} (${id})`);

        switch (type) {
            case 'year':
                router.navigate(`/library/${libraryId}/year/${encodeURIComponent(name)}`);
                break;
            case 'genres':
                router.navigate(`/library/${libraryId}/genre/${id}`);
                break;
            case 'studios':
                router.navigate(`/library/${libraryId}/studio/${id}`);
                break;
            case 'directors':
            case 'writers':
                // Search by PersonId
                router.navigate(`/library/${libraryId}/person/${id}`);
                break;
            case 'tags':
                router.navigate(`/library/${libraryId}/tag/${encodeURIComponent(name)}`);
                break;
            default:
                log.warn(`Unhandled metadata type "${type}"`);
                return;
        }
    }
};
