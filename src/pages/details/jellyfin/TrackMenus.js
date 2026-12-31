import { PlayerSettings } from '../../../utils/PlayerSettings.js';
import {
    resolveBestAudioStream,
    resolveSubtitleStream,
    getEffectiveSubtitleMode
} from '../../../player/core/StreamUtils.js';
import { MediaHelper } from '../../../player/core/MediaHelper.js';
import { prewarmManager } from '../../../player/core/PrewarmManager.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';

const log = logger.create('DetailsPage');

export const TrackMenus = {
    _showAudioTrackMenu() {
        const mediaSource =
            this._item?.MediaSources?.find((m) => m.Id === this._selectedMediaSourceId) ||
            this._item?.MediaSources?.[0];
        if (!mediaSource?.MediaStreams) return;

        const key = 'Audio';
        const tracks = mediaSource.MediaStreams.filter((s) => s.Type === key);

        // Find current selection (or default)
        let currentIndex = this._selectedAudioIndex;
        if (currentIndex === undefined) {
            const bestStream = resolveBestAudioStream(mediaSource);
            if (bestStream) {
                currentIndex = bestStream.Index;
            } else {
                const defaultStream = tracks.find(
                    (s) => s.Index === this._item.MediaSources[0].DefaultAudioStreamIndex
                );
                currentIndex = defaultStream ? defaultStream.Index : tracks[0]?.Index || 0;
            }
        }

        this._renderTrackSelectionMenu(i18n.t('Audio'), tracks, currentIndex, (index) => {
            if (this._selectedAudioIndex === index) return;

            this._selectedAudioIndex = index;
            log.info('Selected Audio Index:', index);

            // Persist track selection per-item and series-wide with full metadata to survive re-indexing
            const activeTrack = tracks.find((s) => s.Index === index);
            MediaHelper.saveTrackMemory(
                this._itemId,
                'Audio',
                activeTrack || index,
                mediaSource,
                this._item?.SeriesId || null
            );

            // Re-render hero header to update the audio specifications pill
            this._renderHeroText();
            // Re-trigger zero-latency prewarm with updated audio track selection
            if (
                this._item &&
                (this._item.Type === 'Movie' ||
                    this._item.Type === 'Episode' ||
                    this._item.Type === 'Video' ||
                    this._item.Type === 'Trailer')
            ) {
                prewarmManager.prewarm(this._item, {
                    mediaSourceId: this._selectedMediaSourceId || this._item.MediaSources?.[0]?.Id,
                    audioStreamIndex: index,
                    subtitleStreamIndex: this._selectedSubtitleIndex
                });
            }
        });
    },

    _showSubtitleTrackMenu() {
        // Find the selected media source (or default to the first one)
        const mediaSource =
            this._item?.MediaSources?.find((m) => m.Id === this._selectedMediaSourceId) ||
            this._item?.MediaSources?.[0];
        // Guard check: Ensure media source streams exist
        if (!mediaSource?.MediaStreams) return;

        const key = 'Subtitle';

        // =========================================================================
        // PGS Subtitle Filter Guard
        //
        // If the user has disabled PGS rendering completely in settings ('disable'),
        // we want to exclude PGS tracks from the list of subtitle tracks that the
        // user can manually select in the details page subtitle menu.
        // =========================================================================
        const disablePgs = PlayerSettings.get('pgsPlaybackMode') === 'disable';
        const tracks = mediaSource.MediaStreams.filter((s) => {
            // Match subtitle type
            if (s.Type !== key) return false;

            // Skip disabled PGS tracks
            if (disablePgs) {
                const codec = (s.Codec || '').toLowerCase();
                if (codec === 'pgs' || codec === 'pgssub') {
                    return false;
                }
            }
            return true;
        });

        // ---------------------------------------------------------------------
        // Determine Current Track Selection Index
        // ---------------------------------------------------------------------
        // If a selection has not yet been locked in, resolve it according to the
        // active Subtitle Mode preference (e.g. None, OnlyForced, Default, Always)
        let currentIndex = this._selectedSubtitleIndex;
        const effectiveSubMode = getEffectiveSubtitleMode();
        if (currentIndex === undefined || (effectiveSubMode === 'Always' && currentIndex === -1)) {
            currentIndex = resolveSubtitleStream(mediaSource, {
                audioStreamIndex: this._selectedAudioIndex
            });
        }

        // Add "Off" option to the selection track list
        const displayTracks = [{ Index: -1, DisplayTitle: i18n.t('Off'), Title: i18n.t('Off') }, ...tracks];

        // Render the track selection menu modal on screen
        this._renderTrackSelectionMenu(i18n.t('Subtitles'), displayTracks, currentIndex, (index) => {
            // Guard check: If selection did not change, skip update
            if (this._selectedSubtitleIndex === index) return;

            // Update local selected index and log the choice
            this._selectedSubtitleIndex = index;
            log.info('Selected Subtitle Index:', index);

            // Persist track selection per-item and series-wide with full metadata to survive re-indexing
            const activeTrack = displayTracks.find((s) => s.Index === index);
            MediaHelper.saveTrackMemory(
                this._itemId,
                'Subtitle',
                activeTrack || index,
                mediaSource,
                this._item?.SeriesId || null
            );

            // Re-trigger zero-latency prewarm with updated subtitle track selection
            if (
                this._item &&
                (this._item.Type === 'Movie' ||
                    this._item.Type === 'Episode' ||
                    this._item.Type === 'Video' ||
                    this._item.Type === 'Trailer')
            ) {
                prewarmManager.prewarm(this._item, {
                    mediaSourceId: this._selectedMediaSourceId || this._item.MediaSources?.[0]?.Id,
                    audioStreamIndex: this._selectedAudioIndex,
                    subtitleStreamIndex: index
                });
            }
        });
    }
};
