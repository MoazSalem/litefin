export const DetailsActions = {
    _bindActions() {
        let lastActivateTime = 0;
        const handleActivate = (e, callback) => {
            const now = Date.now();
            if (now - lastActivateTime < 400) return;
            lastActivateTime = now;
            e.preventDefault();
            e.stopPropagation();
            callback();
        };

        // Play button
        const playBtn = this.$('.play-btn');
        if (playBtn) {
            playBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._play()));
            playBtn.addEventListener('click', (e) => handleActivate(e, () => this._play()));
        }

        // Resume button
        const resumeBtn = this.$('.resume-btn');
        if (resumeBtn) {
            resumeBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._play({ resume: true })));
            resumeBtn.addEventListener('click', (e) => handleActivate(e, () => this._play({ resume: true })));
        }

        // Previous Episode button
        const prevEpBtn = this.$('.prev-episode-btn');
        if (prevEpBtn) {
            prevEpBtn.addEventListener('mousedown', (e) =>
                handleActivate(e, () => this._navigateToAdjacentEpisode(this._prevEpisode))
            );
            prevEpBtn.addEventListener('click', (e) =>
                handleActivate(e, () => this._navigateToAdjacentEpisode(this._prevEpisode))
            );
        }

        // Next Episode button
        const nextEpBtn = this.$('.next-episode-btn');
        if (nextEpBtn) {
            nextEpBtn.addEventListener('mousedown', (e) =>
                handleActivate(e, () => this._navigateToAdjacentEpisode(this._nextEpisode))
            );
            nextEpBtn.addEventListener('click', (e) =>
                handleActivate(e, () => this._navigateToAdjacentEpisode(this._nextEpisode))
            );
        }

        // Watched button
        const watchedBtn = this.$('.watched-btn');
        if (watchedBtn) {
            watchedBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._toggleWatched()));
            watchedBtn.addEventListener('click', (e) => handleActivate(e, () => this._toggleWatched()));
        }

        // Reset button
        const resetBtn = this.$('.reset-btn');
        if (resetBtn) {
            resetBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._resetProgress()));
            resetBtn.addEventListener('click', (e) => handleActivate(e, () => this._resetProgress()));
        }

        // Ghost button
        const ghostBtn = this.$('.ghost-btn');
        if (ghostBtn) {
            ghostBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._play({ ghostMode: true })));
            ghostBtn.addEventListener('click', (e) => handleActivate(e, () => this._play({ ghostMode: true })));
        }

        // Trailer button
        const trailerBtn = this.$('.trailer-btn');
        if (trailerBtn) {
            trailerBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._playback().playTrailer()));
            trailerBtn.addEventListener('click', (e) => handleActivate(e, () => this._playback().playTrailer()));
        }

        // Shuffle button
        const shuffleBtn = this.$('.shuffle-btn');
        if (shuffleBtn) {
            shuffleBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._shufflePlay()));
            shuffleBtn.addEventListener('click', (e) => handleActivate(e, () => this._shufflePlay()));
        }

        // Subtitle button
        const subtitleBtn = this.$('.subtitle-btn');
        if (subtitleBtn) {
            subtitleBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._showSubtitleTrackMenu()));
            subtitleBtn.addEventListener('click', (e) => handleActivate(e, () => this._showSubtitleTrackMenu()));
        }

        // Audio button
        const audioBtn = this.$('.audio-btn');
        if (audioBtn) {
            audioBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._showAudioTrackMenu()));
            audioBtn.addEventListener('click', (e) => handleActivate(e, () => this._showAudioTrackMenu()));
        }

        // More button
        const moreBtn = this.$('.more-btn');
        if (moreBtn) {
            moreBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._showMoreOptionsModal()));
            moreBtn.addEventListener('click', (e) => handleActivate(e, () => this._showMoreOptionsModal()));
        }

        // See more button
        const seeMoreBtn = this.$('.see-more-btn');
        if (seeMoreBtn) {
            // Route events through the central handler to manage activation limits.
            seeMoreBtn.addEventListener('mousedown', (e) => handleActivate(e, () => this._showFullOverview()));
            seeMoreBtn.addEventListener('click', (e) => handleActivate(e, () => this._showFullOverview()));
        }
    },

    /**
     * Balances action buttons evenly across exactly 2 rows in mobile portrait orientation.
     * Evaluates all visible action buttons inside the action bar and dynamically injects
     * a .mobile-action-break element at Math.ceil(total / 2) so that:
     * - 8 buttons split into exactly 4 and 4
     * - 9 buttons split into 5 and 4
     * - 7 buttons split into 4 and 3
     * - 6 buttons split into 3 and 3
     * On desktop/TV/landscape viewports, CSS suppresses the break with display: none.
     */
    _balanceMobileActionRows() {
        const actionsContainer = this.$('#actions');
        if (!actionsContainer) return;

        // Clean up any previously inserted break elements
        const existingBreaks = actionsContainer.querySelectorAll('.mobile-action-break');
        existingBreaks.forEach((b) => b.remove());

        // Select all currently visible button elements
        const visibleBtns = Array.from(actionsContainer.querySelectorAll('button:not(.hidden)'));
        if (visibleBtns.length < 4) return;

        // Calculate the halfway mark to divide items into two uniform rows
        const splitIndex = Math.ceil(visibleBtns.length / 2);
        const breakEl = document.createElement('div');
        breakEl.className = 'mobile-action-break';
        visibleBtns[splitIndex - 1].after(breakEl);
    }
};
