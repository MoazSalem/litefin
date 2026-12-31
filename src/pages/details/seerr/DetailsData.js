import { api } from '../../../api/ApiClient.js';
import { seerr } from '../../../api/seerrClient.js';

export function requestAdminStatus(users) {
    if (!Array.isArray(users)) return;
    const currentJfId = (api.userId || '').replace(/-/g, '').toLowerCase();
    const me = users.find((u) => {
        const uJfId = (u.jellyfinUserId || '').replace(/-/g, '').toLowerCase();
        return currentJfId && uJfId && uJfId === currentJfId;
    });
    // Bits: 2 = ADMIN, 8192 = MANAGE_REQUESTS
    return !!((me?.permissions || 0) & (2 | 8192));
}

// Bypass the Discover response cache so a stale download is never shown on entry.
export function fetchDetails(mediaType, tmdbId) {
    return seerr.details(mediaType, tmdbId, { fresh: true });
}
