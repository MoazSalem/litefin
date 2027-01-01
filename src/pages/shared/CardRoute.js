const personTypes = new Set(['Person', 'MusicArtist', 'Artist', 'AlbumArtist']);

export function isPersonType(type) {
    return personTypes.has(type);
}

/** Default Jellyfin destination after page-specific actions have been handled. */
export function cardRoute({ type, itemId }) {
    return isPersonType(type) ? `/person/${itemId}` : `/details/${itemId}`;
}
