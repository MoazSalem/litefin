import { eventBus } from '../../../core/EventBus.js';
import { state } from '../../../core/StateManager.js';
import { prewarmManager } from '../../../player/core/PrewarmManager.js';
import { animeMarkerService } from '../../../utils/AnimeMarkerService.js';

export const DetailsEvents = {
    _subscribeToUpdates() {
        // Listen for server-side user data updates (e.g. playback progress or watched commits)
        this._onRemoteUserDataChanged = (userDataList) => {
            if (!this._item || !Array.isArray(userDataList)) return;
            const match = userDataList.find((u) => u.ItemId === this._itemId || u.ItemId === this._item.Id);
            if (!match) return;

            // Update active item UserData in place
            this._item.UserData = this._item.UserData || {};
            if (match.PlaybackPositionTicks !== undefined) {
                this._item.UserData.PlaybackPositionTicks = match.PlaybackPositionTicks;
            }
            if (match.Played !== undefined) {
                this._item.UserData.Played = match.Played;
            }
            if (match.PlayCount !== undefined) {
                this._item.UserData.PlayCount = match.PlayCount;
            }
            if (match.IsFavorite !== undefined) {
                this._item.UserData.IsFavorite = match.IsFavorite;
            }
            if (match.LastPlayedDate) {
                this._item.UserData.LastPlayedDate = match.LastPlayedDate;
            }

            // Update stop snapshot so local memory aligns with committed server state.
            // Only mark as near-complete (position cleared) when Played is true and no
            // active resume position remains; previously-watched items being rewatched
            // carry Played: true alongside a non-zero PlaybackPositionTicks.
            const stopSnapshot = {
                itemId: this._item.Id,
                seriesId: this._item.SeriesId || null,
                seasonId: this._item.SeasonId || null,
                positionTicks: match.PlaybackPositionTicks || 0,
                durationTicks: this._item.RunTimeTicks || 0,
                isNearComplete: Boolean(match.Played) && !(match.PlaybackPositionTicks > 0),
                timestamp: Date.now()
            };
            state.set(`playback:lastStopped:${this._item.Id}`, stopSnapshot);
            state.set('playback:lastStopped', stopSnapshot);

            // Update UI action buttons (Play vs Resume, resume timestamp label)
            this._updateButtons();

            // Re-trigger prewarm with the updated authoritative resume position
            if (
                this._item.Type === 'Movie' ||
                this._item.Type === 'Episode' ||
                this._item.Type === 'Video' ||
                this._item.Type === 'Trailer'
            ) {
                prewarmManager.prewarm(this._item, {
                    mediaSourceId: this._selectedMediaSourceId || this._item.MediaSources?.[0]?.Id,
                    audioStreamIndex: this._selectedAudioIndex,
                    subtitleStreamIndex: this._selectedSubtitleIndex
                });
            }
        };
        eventBus.on('remote:userdatachanged', this._onRemoteUserDataChanged);

        // ----------------------------------------------------------------
        // Subscribe to background anime companion marker resolution
        // ----------------------------------------------------------------
        // Ensures episode badges (Filler, Mixed, Audio tracks) update automatically
        // in the active view as soon as companion markers finish loading over the network
        // ----------------------------------------------------------------
        this._markerUnsub = animeMarkerService.onMarkersLoaded((loadedSeriesId, markers) => {
            if (this._isDestroyed) return;
            const currentSeriesId =
                this._item?.Type === 'Series'
                    ? this._itemId
                    : this._item?.SeriesId || this._item?.ParentId || this._parentSeries?.Id;
            if (!currentSeriesId) return;
            if (animeMarkerService.normalizeId(currentSeriesId) === animeMarkerService.normalizeId(loadedSeriesId)) {
                this._seriesMarkers = markers;
                this._updateHeroAnimeBadges();
                this._updateEpisodeBadges();
            }
        });
    }
};
