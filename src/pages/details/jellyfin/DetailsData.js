import { storage } from '../../../utils/StorageService.js';
import { api } from '../../../api/index.js';

/** The initial query includes SeriesId. Refresh preserves the smaller field list. */
export function detailsFields(includeSeries) {
    const richMetadataStyle =
        storage.getItem('pref:richMetadataStyle') ||
        (storage.getItem('pref:hideRichMetadata') === 'true' ? 'none' : 'genres-studios-writers');
    const hideRich = richMetadataStyle === 'none';
    const hideCast = storage.getItem('pref:hideCastSection') === 'true';

    const requestedFields = [
        'MediaStreams',
        'MediaSources',
        'RunTimeTicks',
        'Chapters',
        'Trickplay',
        'Overview',
        'LibraryId',
        'CanDelete',
        'Width',
        'Height',
        'CameraMake',
        'CameraModel',
        'ExposureTime',
        'FocalLength',
        'Aperture',
        'Altitude',
        'DateCreated',
        'PremiereDate',
        'ProviderIds',
        'SeriesTmdbId'
    ];

    if (includeSeries) requestedFields.unshift('SeriesId');

    if (!hideRich) {
        requestedFields.push('Genres', 'GenreItems');
        if (richMetadataStyle === 'all' || richMetadataStyle === 'genres-studios-writers') {
            requestedFields.push('Studios');
        }
        if (richMetadataStyle === 'all') {
            requestedFields.push('Tags');
        }
        if (
            richMetadataStyle === 'all' ||
            richMetadataStyle === 'genres-studios-writers' ||
            richMetadataStyle === 'genres-writers'
        ) {
            requestedFields.push('People');
        }
    }

    if (!hideCast && !requestedFields.includes('People')) {
        requestedFields.push('People');
    }

    // When the card rating badge feature is on, the Similar and other secondary
    // card rows on this page also display rating badges — but those rows fetch
    // their own items. The primary item detail itself already carries
    // CommunityRating/CriticRating by default from the server when it's stored;
    // requesting them explicitly here is harmless and ensures they're present
    // even on servers that strip unrequested fields.
    if (storage.getItem('pref:cardRatingsEnabled') === 'true') {
        requestedFields.push('CommunityRating', 'CriticRating');
    }
    return requestedFields.join(',');
}

export function fetchDetails(itemId, fields) {
    return api.getItem(itemId, { Fields: fields });
}
