import MediaPlayback from '../../../core/MediaPlayback.js';

export const DetailsPlayback = {
    _playback() {
        return new MediaPlayback(this, this._item, {
            episodes: this._episodes,
            nextUp: this._nextUp,
            playlistItems: this._playlistItems,
            additionalParts: this._additionalParts,
            mediaSourceId: this._selectedMediaSourceId,
            audioStreamIndex: this._selectedAudioIndex,
            subtitleStreamIndex: this._selectedSubtitleIndex,
            backdropUrl: this._backdropUrl,
            autoChain: true
        });
    },

    _play(options) {
        return this._playback().play(options);
    },

    /**
     * ========================================================================
     * Shuffled Playback Entry Point
     * ========================================================================
     * Initiates playback in shuffle mode.
     * The shuffle flag is forwarded directly in the `isShufflePlay` payload to
     * the central player launcher in App.js. Shuffle mode is activated on the
     * queue only once the item has been validated and playback starts, preventing
     * premature state leakage if resolution fails or exits early.
     */
    _shufflePlay() {
        // Delegate directly to _play with the shuffle intent enabled
        this._play({ isShufflePlay: true });
    }
};
