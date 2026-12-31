import {
    resolveBestAudioStream,
    resolveSubtitleStream,
    isForcedStream,
    getEffectiveSubtitleMode
} from '../../../player/core/StreamUtils.js';
import { MediaHelper } from '../../../player/core/MediaHelper.js';
import { prewarmManager } from '../../../player/core/PrewarmManager.js';
import { logger } from '../../../utils/Logger.js';
import { storage } from '../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const TrackSelection = {
    /**
     * Restore saved audio and subtitle track selections for the active media source.
     * Uses MediaHelper.resolveSavedTrack to ensure that if Jellyfin re-indexed streams
     * (for instance, after external subtitles are downloaded or deleted), track identities
     * are preserved and in-memory selection indices are dynamically updated.
     *
     * @param {Object} [activeSource] - The active MediaSource to evaluate
     */
    _restoreSavedTrackSelections(activeSource = null) {
        // Resolve target media source from parameter, selected ID, or first available source
        const source =
            activeSource ||
            this._item?.MediaSources?.find((m) => m.Id === this._selectedMediaSourceId) ||
            this._item?.MediaSources?.[0];

        // Guard against missing media source or streams
        if (!source || !source.MediaStreams) {
            this._selectedAudioIndex = undefined;
            this._selectedSubtitleIndex = undefined;
            return;
        }

        // =====================================================================
        // Restore Saved Audio Track
        // =====================================================================
        // Consult track memory, resolving through MediaHelper to reconcile any
        // stream index shifts caused by external subtitles or re-probing.
        const savedAudioTrack = storage.getItem(`track:audio:${this._itemId}`);
        if (savedAudioTrack !== null && savedAudioTrack !== undefined) {
            const resolvedAudio = MediaHelper.resolveSavedTrack(source, 'Audio', savedAudioTrack, this._itemId);
            if (resolvedAudio !== undefined) {
                this._selectedAudioIndex = resolvedAudio;
                log.info(`Restored saved audio track for ${this._itemId}: ${resolvedAudio}`);
            } else {
                this._selectedAudioIndex = undefined;
            }
        } else {
            this._selectedAudioIndex = undefined;
        }

        // Check series-level audio preference for TV episodes if no item-level override exists
        if (this._selectedAudioIndex === undefined && this._item?.SeriesId) {
            const resolvedSeriesAudio = MediaHelper.resolveSeriesTrack(source, 'Audio', this._item.SeriesId);
            if (resolvedSeriesAudio !== undefined) {
                this._selectedAudioIndex = resolvedSeriesAudio;
                log.info(`Restored series-level audio track for ${this._itemId}: ${resolvedSeriesAudio}`);
            }
        }

        // =====================================================================
        // Auto-Resolve Optimal DirectPlay Audio Track for Prewarm
        // =====================================================================
        // If the item has not been played previously (no track persisted in
        // storage), resolve the optimal audio track before triggering prewarm.
        // On media with TrueHD default tracks (e.g. 4K Dolby Vision releases),
        // this selects the compatible AC3/EAC3 backup track instead of allowing
        // the server to evaluate the unsupported TrueHD default. This ensures the
        // background PlaybackInfo prewarm requests the exact direct-playable stream,
        // preventing transcode degradation and whitewashed video on first play.
        if (this._selectedAudioIndex === undefined) {
            const bestStream = resolveBestAudioStream(source);
            if (bestStream) {
                this._selectedAudioIndex = bestStream.Index;
                log.info(
                    `Auto-selected DirectPlay audio track for ${this._itemId}: ${this._selectedAudioIndex} (${bestStream.Codec})`
                );
            }
        }

        // =====================================================================
        // Restore Saved Subtitle Track
        // =====================================================================
        // Restore subtitle selection, verifying identity through MediaHelper.
        const savedSubtitleTrack = storage.getItem(`track:subtitle:${this._itemId}`);
        const effectiveSubtitleMode = getEffectiveSubtitleMode();

        // ---------------------------------------------------------------------
        // Subtitle Track Selection Resolution
        // ---------------------------------------------------------------------
        // 1. Check item-specific saved track override if one exists
        // Guard: If Subtitle Mode is 'None', never restore saved tracks.
        // If Subtitle Mode is 'OnlyForced', only restore if the saved track is actually forced.
        if (savedSubtitleTrack !== null && savedSubtitleTrack !== undefined && effectiveSubtitleMode !== 'None') {
            const resolvedSubtitle = MediaHelper.resolveSavedTrack(
                source,
                'Subtitle',
                savedSubtitleTrack,
                this._itemId
            );
            if (resolvedSubtitle !== undefined) {
                if (effectiveSubtitleMode === 'OnlyForced') {
                    const candidateStream = source.MediaStreams?.find(
                        (s) => s.Type === 'Subtitle' && s.Index === resolvedSubtitle
                    );
                    if (candidateStream && isForcedStream(candidateStream)) {
                        this._selectedSubtitleIndex = resolvedSubtitle;
                        log.info(`Restored saved forced subtitle track for ${this._itemId}: ${resolvedSubtitle}`);
                    } else {
                        this._selectedSubtitleIndex = undefined;
                    }
                } else if (effectiveSubtitleMode === 'Always' && resolvedSubtitle === -1) {
                    // In Always mode, do not restore an Off (-1) state from previous sessions.
                    // Subtitles must always display; leave undefined so automatic language resolution runs.
                    this._selectedSubtitleIndex = undefined;
                } else {
                    this._selectedSubtitleIndex = resolvedSubtitle;
                    log.info(`Restored saved subtitle track for ${this._itemId}: ${resolvedSubtitle}`);
                }
            } else {
                this._selectedSubtitleIndex = undefined;
            }
        } else {
            this._selectedSubtitleIndex = undefined;
        }

        // 2. Check series-level subtitle preference for TV episodes if no item-level override exists
        // Guard: Do NOT restore series subtitle preferences if the user has globally or
        // server-side set Subtitle Mode to 'None' or 'OnlyForced'.
        if (
            this._selectedSubtitleIndex === undefined &&
            this._item?.SeriesId &&
            effectiveSubtitleMode !== 'None' &&
            effectiveSubtitleMode !== 'OnlyForced'
        ) {
            const resolvedSeriesSubtitle = MediaHelper.resolveSeriesTrack(source, 'Subtitle', this._item.SeriesId);
            if (resolvedSeriesSubtitle !== undefined) {
                if (effectiveSubtitleMode === 'Always' && resolvedSeriesSubtitle === -1) {
                    // In Always mode, do not inherit an Off state from series track memory
                    this._selectedSubtitleIndex = undefined;
                } else {
                    this._selectedSubtitleIndex = resolvedSeriesSubtitle;
                    log.info(`Restored series-level subtitle track for ${this._itemId}: ${resolvedSeriesSubtitle}`);
                }
            }
        }

        // 3. Fallback: If still unresolved, determine subtitle index from active Subtitle Mode setting
        if (this._selectedSubtitleIndex === undefined && source?.MediaStreams) {
            this._selectedSubtitleIndex = resolveSubtitleStream(source, {
                audioStreamIndex: this._selectedAudioIndex
            });
            log.info(
                `Resolved subtitle track from Subtitle Mode (${effectiveSubtitleMode}): ${this._selectedSubtitleIndex}`
            );
        }

        // =====================================================================
        // Refresh Prewarm With Reconciled Tracks
        // =====================================================================
        // Trigger background prewarm for playable media items with the reconciled tracks
        const isGameItem = this._isGame(this._item);
        if (
            !isGameItem &&
            this._item &&
            (this._item.Type === 'Movie' ||
                this._item.Type === 'Episode' ||
                this._item.Type === 'Video' ||
                this._item.Type === 'Trailer')
        ) {
            prewarmManager.prewarm(this._item, {
                mediaSourceId: this._selectedMediaSourceId || source.Id,
                audioStreamIndex: this._selectedAudioIndex,
                subtitleStreamIndex: this._selectedSubtitleIndex
            });
        }
    },

    _versionSelected(id) {
        if (this._selectedMediaSourceId === id) return;

        this._selectedMediaSourceId = id;
        log.info('Selected Media Source ID:', id);

        // Reset track selections when version changes as stream indices are source-specific
        this._selectedAudioIndex = undefined;
        this._selectedSubtitleIndex = undefined;

        // =================================================================
        // Auto-Resolve DirectPlay Audio Track for New Version
        // =================================================================
        // When switching to an alternative media source (e.g. 4K vs 1080p),
        // auto-select the best audio track for the new source so background
        // prewarming immediately generates a valid DirectPlay stream profile.
        // =================================================================
        const newSource = this._item.MediaSources?.find((m) => m.Id === id);
        if (newSource) {
            const bestStream = resolveBestAudioStream(newSource);
            if (bestStream) {
                this._selectedAudioIndex = bestStream.Index;
                log.info(
                    `Auto-selected DirectPlay audio track for version ${id}: ${this._selectedAudioIndex} (${bestStream.Codec})`
                );
            }
        }

        // Re-render hero header and technical details to reflect the selected version
        this._renderHeroText();
        // Re-trigger zero-latency prewarm for the newly selected version
        if (
            this._item &&
            (this._item.Type === 'Movie' ||
                this._item.Type === 'Episode' ||
                this._item.Type === 'Video' ||
                this._item.Type === 'Trailer')
        ) {
            prewarmManager.prewarm(this._item, {
                mediaSourceId: id,
                audioStreamIndex: this._selectedAudioIndex,
                subtitleStreamIndex: this._selectedSubtitleIndex
            });
        }
    }
};
