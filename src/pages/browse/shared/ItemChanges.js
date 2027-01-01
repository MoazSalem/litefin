/** Collect changes for one suspended page. Detach before starting any async refresh. */
export function watchItemChanges(eventBus) {
    const userDataChanges = new Map();
    const metadataIds = new Set();
    let metadataAll = false;
    let imagesChanged = false;

    function onUserData(change) {
        if (!change?.itemId) return;
        const previous = userDataChanges.get(change.itemId);
        userDataChanges.set(change.itemId, {
            userData: { ...previous?.userData, ...change.userData },
            seriesId: change.seriesId || previous?.seriesId || null,
            seasonId: change.seasonId || previous?.seasonId || null,
            type: change.type || previous?.type || null
        });
    }

    function onMetadata(change) {
        if (!change) return;
        if (change.scope === 'all') {
            metadataAll = true;
        } else {
            if (change.itemId) metadataIds.add(change.itemId);
            if (change.seriesId) metadataIds.add(change.seriesId);
            if (change.seasonId) metadataIds.add(change.seasonId);
        }
        if (change.imagesChanged) imagesChanged = true;
    }

    eventBus.on('item:userDataChanged', onUserData);
    eventBus.on('item:metadataChanged', onMetadata);
    return () => {
        eventBus.off('item:userDataChanged', onUserData);
        eventBus.off('item:metadataChanged', onMetadata);
        return {
            userDataChanges: userDataChanges.size ? userDataChanges : null,
            metadataIds: metadataIds.size ? metadataIds : null,
            metadataAll,
            imagesChanged
        };
    };
}

export function hasMetadataChanges(items, ids) {
    return items.some(
        (item) =>
            item &&
            (ids.has(item.Id) || (item.SeriesId && ids.has(item.SeriesId)) || (item.SeasonId && ids.has(item.SeasonId)))
    );
}

/** Index played changes once, even when Home patches several rows. */
export function prepareCardUpdates(changes, renderer) {
    const changedSeries = new Set();
    let playedChanged = false;
    for (const change of changes.values()) {
        if (change.userData?.Played === undefined) continue;
        playedChanged = true;
        if (change.seriesId) changedSeries.add(change.seriesId);
    }

    function patch(items, container) {
        let patched = false;
        let needsReload = false;
        for (const item of items) {
            if (!item) continue;
            // A played episode also changes its parent series' unplayed count.
            if (changedSeries.has(item.Id)) needsReload = true;
            const change = changes.get(item.Id);
            if (!change) continue;
            patched = true;
            item.UserData = { ...item.UserData, ...change.userData };
            if (!container) continue;
            const cards = container.querySelectorAll(`.media-card[data-item-id="${item.Id}"]`);
            for (let i = 0; i < cards.length; i++) renderer.patchCardUserData(cards[i], item);
        }
        return { patched, needsReload };
    }

    return { playedChanged, patch };
}
