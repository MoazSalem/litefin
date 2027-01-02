import { api } from '../api/index.js';

const listParams = { Limit: null, Fields: '', EnableImages: false, EnableUserData: false };
const requestOptions = { cache: 'no-store', suppressUnauthorized: true, warnOnError: true };
const batchSize = 4;

export async function getRemovalTargets(itemId, kind, isActive) {
    if (kind === 'collection') {
        try {
            const response = await api.getItemCollections(itemId, {}, { ...requestOptions, throwOnError: true });
            return response.Items || [];
        } catch (error) {
            // Older servers without the Litefin plugin can still list collection children.
            if (error.status !== 404) throw error;
        }
    }

    if (!isActive()) return [];
    const { Items: candidates = [] } = await api.getItems(
        { ...listParams, IncludeItemTypes: kind === 'playlist' ? 'Playlist' : 'BoxSet' },
        requestOptions
    );
    const targets = [];
    for (let start = 0; start < candidates.length && isActive(); start += batchSize) {
        const matches = await Promise.all(
            candidates.slice(start, start + batchSize).map(async (target) => {
                try {
                    if (kind === 'collection') {
                        const { Items: children = [] } = await api.getItems(
                            { ...listParams, ParentId: target.Id, Recursive: false },
                            requestOptions
                        );
                        return children.some((child) => child.Id === itemId) ? target : null;
                    }

                    const permissions = await api.getPlaylistUser(target.Id, requestOptions);
                    if (!permissions?.CanEdit || !isActive()) return null;
                    const { Items: entries = [] } = await api.getPlaylistItems(target.Id, listParams, requestOptions);
                    const entryIds = entries
                        .filter((entry) => entry.Id === itemId && entry.PlaylistItemId)
                        .map((entry) => entry.PlaylistItemId);
                    return entryIds.length ? { ...target, entryIds } : null;
                } catch (error) {
                    // A container can become private or disappear after being listed.
                    if ([401, 403, 404].includes(error.status)) return null;
                    throw error;
                }
            })
        );
        targets.push(...matches.filter(Boolean));
    }
    return targets;
}
