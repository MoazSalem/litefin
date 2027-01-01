import { api } from '../../../api/index.js';
import { log } from '../LibraryConfig.js';

export const GenreRows = {
    _requestGenreRows(result) {
        const allGenres = result.Items || [];

        // Fetch items for ALL genres in parallel (Limit 12 per genre)
        // We pre-load data so we don't need row-intersections
        const collectionType = this.state.libraryInfo?.CollectionType;
        const includeItemTypes =
            collectionType === 'tvshows'
                ? 'Series'
                : collectionType === 'movies'
                  ? 'Movie'
                  : collectionType === 'music'
                    ? 'MusicAlbum'
                    : 'Movie,Series';

        const rowPromises = allGenres.map(async (genre) => {
            const params = {
                ParentId: this.state.libraryId,
                GenreIds: genre.Id,
                StartIndex: 0,
                Limit: 12, // Max 12 items as requested
                Recursive: true,
                IncludeItemTypes: includeItemTypes,
                Fields: 'ProductionYear,CommunityRating',
                ImageTypeLimit: 1,
                EnableImageTypes: 'Primary,Backdrop,Thumb'
            };

            try {
                const itemsResult = await api.getItems(params);
                return {
                    title: genre.Name,
                    genreId: genre.Id,
                    isLazy: false, // Data is fully loaded
                    items: itemsResult.Items || [],
                    // Render 1:1 album-cover cards inside music genre rows without affecting other libraries
                    ...(collectionType === 'music' ? { cardType: 'square' } : {}),
                    contextType: 'genre'
                };
            } catch (err) {
                log.warn(`Failed to load items for genre ${genre.Name}`, err);
                return null;
            }
        });
        return Promise.all(rowPromises);
    }
};
