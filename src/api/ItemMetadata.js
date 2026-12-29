/**
 * Provenance for single-item responses. The symbol survives queue merges without
 * adding anything to JSON sent to the server or extending the DTO's lifetime.
 */
const ITEM_METADATA = Symbol('itemMetadata');
const ITEM_METADATA_TTL_MS = 180000;

export function recordItemMetadata(item, scope, fetchedAt) {
    if (item?.Id && scope) {
        item[ITEM_METADATA] = { id: item.Id, scope, fetchedAt, chapters: item.Chapters, full: true };
    }
    return item;
}

function isCurrentMetadata(item, scope, metadata) {
    const age = metadata ? Date.now() - metadata.fetchedAt : Infinity;
    return Boolean(
        metadata &&
        metadata.id === item?.Id &&
        metadata.scope === scope &&
        age >= 0 &&
        age < ITEM_METADATA_TTL_MS
    );
}

export function hasStaleItemMetadata(item, scope) {
    const metadata = item?.[ITEM_METADATA];
    return Boolean(metadata && !isCurrentMetadata(item, scope, metadata));
}

export function hasFreshFullItemMetadata(item, scope) {
    const metadata = item?.[ITEM_METADATA];
    return Boolean(metadata?.full && isCurrentMetadata(item, scope, metadata));
}

export function isPlaybackVideoItem(item) {
    return ['Movie', 'Episode', 'Video'].includes(item?.Type);
}

export function canReusePlaybackItem(item, itemId, scope, mediaSourceId) {
    return Boolean(
        item?.Id === itemId &&
        hasFreshFullItemMetadata(item, scope) &&
        item.RunTimeTicks > 0 &&
        item.UserData &&
        Array.isArray(item.MediaSources) &&
        item.MediaSources.some(
            (source) => source?.Id && Array.isArray(source.MediaStreams) && (!mediaSourceId || source.Id === mediaSourceId)
        )
    );
}

export function copyPlaybackItem(item) {
    const metadata = item[ITEM_METADATA];
    const copy = JSON.parse(JSON.stringify(item));
    if (metadata) {
        copy[ITEM_METADATA] = {
            ...metadata,
            chapters: item.Chapters === metadata.chapters ? copy.Chapters : undefined
        };
    }
    return copy;
}

export function hasKnownEmptyChapters(item, scope) {
    const metadata = item?.[ITEM_METADATA];
    return Boolean(
        isCurrentMetadata(item, scope, metadata) &&
        item.Chapters === metadata.chapters &&
        Array.isArray(item.Chapters) &&
        item.Chapters.length === 0
    );
}

/**
 * Keep queue and plugin fields intact while filling in missing playback data.
 * Only the chapters from the actual single-item response carry its provenance.
 */
export function backfillPlaybackItem(item, fresh) {
    if (!fresh || fresh.Id !== item.Id) return;

    if (!item.RunTimeTicks && fresh.RunTimeTicks) item.RunTimeTicks = fresh.RunTimeTicks;
    if (!item.MediaSources?.length && fresh.MediaSources?.length) item.MediaSources = fresh.MediaSources;
    if (!item.Chapters?.length && Array.isArray(fresh.Chapters)) {
        item.Chapters = fresh.Chapters;
        const metadata = fresh[ITEM_METADATA];
        if (metadata) {
            item[ITEM_METADATA] = { ...metadata, full: false };
        }
    }
    if (!Object.keys(item.Trickplay || {}).length && fresh.Trickplay) item.Trickplay = fresh.Trickplay;
}
