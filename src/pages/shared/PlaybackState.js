import { state } from '../../core/StateManager.js';

export const PlaybackState = {
    /**
     * Reconciles an item's UserData against authoritative client playback state
     * captured when the player stopped. Prevents read-after-write race conditions
     * where the server's SQLite database has not finished committing the stop report.
     *
     * @param {Object} item - Media item with UserData
     * @private
     */
    _reconcileItemWithLastStopped(item) {
        if (!item?.Id) return;

        // Retrieve last stopped snapshot from item-scoped key, bounded map, or singular fallback
        const lastStopped =
            state.get(`playback:lastStopped:${item.Id}`) ||
            state.get('playback:lastStoppedMap')?.[item.Id] ||
            (state.get('playback:lastStopped')?.itemId === item.Id ? state.get('playback:lastStopped') : null);

        if (!lastStopped) return;

        // Determine if local snapshot is still authoritative
        const lastPlayedMs = item.UserData?.LastPlayedDate ? new Date(item.UserData.LastPlayedDate).getTime() : 0;
        const isNewerThanServer = lastPlayedMs > 0 && lastStopped.timestamp > lastPlayedMs;
        const isRecent = Date.now() - lastStopped.timestamp < 900000; // 15 minutes

        if (!isRecent && !isNewerThanServer) return;

        item.UserData = item.UserData || {};
        if (lastStopped.isNearComplete) {
            item.UserData.Played = true;
            item.UserData.PlaybackPositionTicks = 0;
            item.UserData.UnplayedItemCount = 0;
        } else if (lastStopped.positionTicks > 0) {
            item.UserData.PlaybackPositionTicks = lastStopped.positionTicks;
        }
    }
};
