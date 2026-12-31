import { isGame } from '../../../core/MediaPlayback.js';
import { canPlayGhost, canShuffle } from '../../../core/MediaActions.js';
import { router } from '../../../core/Router.js';
import { state } from '../../../core/StateManager.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { PlayerSettings } from '../../../utils/PlayerSettings.js';
import { i18n } from '../../../utils/i18n.js';
import { detailsIcons } from '../../../utils/Icons.js';

export const ActionButtons = {
    _updateButtons() {
        const item = this._item;
        const userData = item.UserData || {};

        // Mount and position FavoriteButton component in the action bar
        this._setupFavoriteButton();

        const playBtn = this.$('.play-btn');
        const resumeBtn = this.$('.resume-btn');
        const watchedBtn = this.$('.watched-btn');

        // Reset state first
        if (playBtn) {
            playBtn.classList.remove('hidden');
            playBtn.setAttribute('tabindex', '0'); // Make focusable
        }
        if (resumeBtn) {
            resumeBtn.classList.add('hidden');
            resumeBtn.setAttribute('tabindex', '-1'); // Remove from focus order when hidden
            resumeBtn.classList.remove('btn-primary');
            resumeBtn.classList.add('btn-secondary');
        }

        // Resume Logic
        if (userData.PlaybackPositionTicks > 0) {
            // If resume point exists: Hide Play, Show Resume as Primary
            if (playBtn) {
                playBtn.classList.add('hidden');
                playBtn.setAttribute('tabindex', '-1'); // Remove from focus order when hidden
            }

            if (resumeBtn) {
                resumeBtn.classList.remove('hidden');
                resumeBtn.setAttribute('tabindex', '0'); // Make focusable when visible
            }

            // Show Reset Button when Resume is active
            const resetBtn = this.$('.reset-btn');
            if (resetBtn) {
                resetBtn.classList.remove('hidden');
                resetBtn.setAttribute('tabindex', '0');
            }
        } else {
            // No resume point: Show Play, Hide Resume & Reset
            if (playBtn) {
                playBtn.classList.remove('hidden');
                playBtn.setAttribute('tabindex', '0');
            }

            if (resumeBtn) {
                resumeBtn.classList.add('hidden');
                resumeBtn.setAttribute('tabindex', '-1');
            }

            const resetBtn = this.$('.reset-btn');
            if (resetBtn) {
                resetBtn.classList.add('hidden');
                resetBtn.setAttribute('tabindex', '-1');
            }
        }

        // Ghost Mode button visibility
        const ghostBtn = this.$('.ghost-btn');
        if (ghostBtn) {
            const isPlayable = canPlayGhost(item);

            // Toggle visibility classes and keyboard accessibility index dynamically.
            if (isPlayable) {
                ghostBtn.classList.remove('hidden');
                ghostBtn.setAttribute('tabindex', '0');
            } else {
                ghostBtn.classList.add('hidden');
                ghostBtn.setAttribute('tabindex', '-1');
            }
        }

        // Photo overrides for Action Buttons
        if (item.Type === 'Photo') {
            if (playBtn) {
                const playIcon = detailsIcons.photo;
                playBtn.innerHTML = `${playIcon} <span>${i18n.t('ViewPhoto') || 'View Photo'}</span>`;
                playBtn.onclick = () => {
                    const parentId = this._item.LibraryId || this._item.ParentId || state.get('activeLibraryId') || '';
                    router.navigate(`/slideshow/${this._itemId}?parentId=${parentId}`);
                };
            }

            const audioBtn = this.$('.audio-btn');
            if (audioBtn) {
                audioBtn.classList.add('hidden');
                audioBtn.setAttribute('tabindex', '-1');
            }
            const subBtn = this.$('.subtitle-btn');
            if (subBtn) {
                subBtn.classList.add('hidden');
                subBtn.setAttribute('tabindex', '-1');
            }
        }

        // The label/style/focus handoff below only applies when Resume is actually
        // the active button (i.e. a resume point exists) — guard it the same way
        // visibility was gated above so it doesn't steal focus from Play when there's
        // nothing to resume.
        if (userData.PlaybackPositionTicks > 0) {
            // Upgrade to primary style
            resumeBtn.classList.remove('btn-secondary');
            resumeBtn.classList.add('btn-primary');

            // Retrieve the resume position from UserData playback position.
            // Convert playback ticks to total minutes. Note that 1 minute is equivalent to 600,000,000 ticks.
            const resumeTime = Math.round(userData.PlaybackPositionTicks / 600000000);

            // Define a variable to store our sleekly formatted timestamp string.
            let timeString = '';

            // Check if the user has watched past 59 minutes (i.e. at least 60 minutes).
            // If so, we format the time using a premium hour-and-minute pattern (e.g., "1h 15m").
            if (resumeTime >= 60) {
                // Compute the absolute number of whole hours.
                const hours = Math.floor(resumeTime / 60);
                // Calculate the remaining minutes left over.
                const minutes = resumeTime % 60;

                // Format the string elegantly. If there are no remaining minutes (e.g. exactly 1 hour),
                // show only the hour to maintain a clean and beautiful minimal aesthetic.
                timeString = minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
            } else {
                // Under 60 minutes, display in simple minute format (e.g., "45m").
                timeString = `${resumeTime}m`;
            }

            // Apply localization to the formatted time label to construct the full button label text.
            const resumeLabel = i18n.t('ResumeAt', [timeString]);
            // Check tooltip display mode
            const tooltipMode = this._getActionTooltipsMode();
            const showTooltips = tooltipMode !== 'hidden';

            if (showTooltips) {
                // When tooltips are enabled, display timestamp only on the button pill
                // and present "Resume Playback" in the tooltip bar.
                resumeBtn.innerHTML = `${detailsIcons.play} <span>${timeString}</span>`;
                resumeBtn.setAttribute('data-tooltip', i18n.t('ResumePlayback') || 'Resume Playback');
            } else {
                // When tooltips are disabled, display full "Resume at {time}" inside the button.
                resumeBtn.innerHTML = `${detailsIcons.play} <span>${resumeLabel}</span>`;
                resumeBtn.setAttribute('data-tooltip', resumeLabel);
            }

            // We hid the Play button, so move focus to the Resume button.
            resumeBtn.focus();
            this._onFocusChangedForTooltip?.(resumeBtn);
        }

        // Watched button
        if (watchedBtn) {
            if (userData.Played) {
                watchedBtn.classList.add('active');
                watchedBtn.innerHTML = detailsIcons.watchedFilled;
            } else {
                watchedBtn.classList.remove('active');
                watchedBtn.innerHTML = detailsIcons.watchedOutline;
            }
        }

        // Shuffle Button Visibility
        const shuffleBtn = this.$('.shuffle-btn');
        if (shuffleBtn) {
            // Playlists get shuffle too — they are inherently sequential,
            // and shuffle is a natural interaction users expect.
            const isShuffleable = canShuffle(item);
            if (item.Type === 'Photo') {
                shuffleBtn.classList.remove('hidden');
                shuffleBtn.setAttribute('tabindex', '0');
                shuffleBtn.setAttribute('aria-label', i18n.t('Slideshow') || 'Slideshow');
                const playIcon = detailsIcons.playLarge;
                shuffleBtn.innerHTML = playIcon;
                shuffleBtn.onclick = () => {
                    // Slideshow auto-starts via query param if we wanted, but right now SlideshowPage
                    // doesn't have an auto start param, user can press play themselves. Thus we just open it.
                    // Wait, we can pass autoPlay=true!
                    const parentId = this._item.LibraryId || this._item.ParentId || state.get('activeLibraryId') || '';
                    router.navigate(`/slideshow/${this._itemId}?parentId=${parentId}&autoPlay=true`);
                };
            } else if (isShuffleable) {
                shuffleBtn.classList.remove('hidden');
                shuffleBtn.setAttribute('tabindex', '0');
            } else {
                shuffleBtn.classList.add('hidden');
                shuffleBtn.setAttribute('tabindex', '-1');
            }
        }

        // Subtitles & Audio Track Button Visibility
        const audioBtn = this.$('.audio-btn');
        const subtitleBtn = this.$('.subtitle-btn');
        const mediaStreams = item.MediaSources?.[0]?.MediaStreams || [];

        if (audioBtn) {
            // Only show audio tracks if there's at least one available to select
            if (mediaStreams.some((s) => s.Type === 'Audio')) {
                audioBtn.classList.remove('hidden');
                audioBtn.setAttribute('tabindex', '0');
            } else {
                audioBtn.classList.add('hidden');
                audioBtn.setAttribute('tabindex', '-1');
            }
        }

        if (subtitleBtn) {
            // =========================================================================
            // PGS Subtitle Filter Guard for Button Visibility
            //
            // We check if there are any available subtitle streams that are NOT disabled
            // PGS tracks. If PGS rendering is disabled completely in settings, PGS streams
            // should not count towards whether the subtitle button is visible. This avoids
            // showing an active subtitle button when the only subtitle tracks are PGS tracks
            // that the user has chosen to hide/disable completely.
            // =========================================================================
            const disablePgs = PlayerSettings.get('pgsPlaybackMode') === 'disable';
            const hasSelectableSubtitles = mediaStreams.some((s) => {
                // We only look at subtitle streams
                if (s.Type !== 'Subtitle') return false;

                // If PGS is disabled, skip PGS/PGSSUB codecs
                if (disablePgs) {
                    const codec = (s.Codec || '').toLowerCase();
                    if (codec === 'pgs' || codec === 'pgssub') {
                        return false;
                    }
                }
                return true;
            });

            // If there's at least one renderable subtitle stream, make the button visible
            if (hasSelectableSubtitles) {
                subtitleBtn.classList.remove('hidden');
                subtitleBtn.setAttribute('tabindex', '0');
            } else {
                // Otherwise, completely hide the subtitle button and remove from focus order
                subtitleBtn.classList.add('hidden');
                subtitleBtn.setAttribute('tabindex', '-1');
            }
        }

        // ── Playlist-specific overrides ──────────────────────────────────────────
        // A Playlist has no single MediaSource — audio stream and subtitle track
        // info live on each individual item, not on the container. Showing these
        // buttons would just open an empty menu, so we hide them.
        if (item.Type === 'Playlist') {
            if (audioBtn) {
                audioBtn.classList.add('hidden');
                audioBtn.setAttribute('tabindex', '-1');
            }
            if (subtitleBtn) {
                subtitleBtn.classList.add('hidden');
                subtitleBtn.setAttribute('tabindex', '-1');
            }
        }

        // ── JellyEmu Game Overrides ──────────────────────────────────────────────
        // If this item is a JellyEmu game ROM, present it cleanly as a console game:
        // - Replace Play icon with Gamepad icon and label "Play Game"
        // - Hide irrelevant media buttons (audio, subtitle, ghost mode, reset progress, trailers)
        if (this._isGame(item)) {
            if (playBtn) {
                const gameIcon = detailsIcons.gamepad || detailsIcons.play;
                const gameLabel = i18n.t('PlayGame') || 'Play Game';
                playBtn.innerHTML = `${gameIcon} <span data-i18n="PlayGame">${gameLabel}</span>`;
                playBtn.setAttribute('data-tooltip', gameLabel);
                playBtn.classList.remove('hidden');
                playBtn.setAttribute('tabindex', '0');
            }
            if (resumeBtn) {
                resumeBtn.classList.add('hidden');
                resumeBtn.setAttribute('tabindex', '-1');
            }
            const resetBtn = this.$('.reset-btn');
            if (resetBtn) {
                resetBtn.classList.add('hidden');
                resetBtn.setAttribute('tabindex', '-1');
            }
            if (ghostBtn) {
                ghostBtn.classList.add('hidden');
                ghostBtn.setAttribute('tabindex', '-1');
            }
            if (audioBtn) {
                audioBtn.classList.add('hidden');
                audioBtn.setAttribute('tabindex', '-1');
            }
            if (subtitleBtn) {
                subtitleBtn.classList.add('hidden');
                subtitleBtn.setAttribute('tabindex', '-1');
            }
            const trailerBtn = this.$('.trailer-btn');
            if (trailerBtn) {
                trailerBtn.classList.add('hidden');
                trailerBtn.setAttribute('tabindex', '-1');
            }
            const shuffleBtn = this.$('.shuffle-btn');
            if (shuffleBtn) {
                shuffleBtn.classList.add('hidden');
                shuffleBtn.setAttribute('tabindex', '-1');
            }
        }

        // Ensure tooltip is evaluated and displayed for whichever action button is currently active/focused (Play or Resume)
        requestAnimationFrame(() => {
            const activeActionsBtn =
                document.activeElement && document.activeElement.closest('#actions')
                    ? document.activeElement
                    : this.$('.resume-btn:not(.hidden)') || this.$('.play-btn');
            this._onFocusChangedForTooltip?.(activeActionsBtn);
            // Balance action buttons evenly across 2 rows for mobile portrait orientation
            this._balanceMobileActionRows();
        });
    },

    /**
     * Determines whether the given item represents a JellyEmu game.
     * ROM items imported through the JellyEmu plugin are resolved as Books with 'JellyEmu' tag.
     * @param {Object} item
     * @returns {boolean}
     * @private
     */
    _isGame(item = this._item) {
        return isGame(item);
    },

    /**
     * Resolves the primary gaming platform tag for display badges.
     * @param {Object} item
     * @returns {string} Platform name (e.g. 'SNES', 'GBA', 'PlayStation')
     * @private
     */
    _getGamePlatformTag(item = this._item) {
        if (!item || !Array.isArray(item.Tags)) return '';
        // Skip generic markers, return first specific console platform tag
        const skipTags = new Set(['JellyEmu', 'Game', 'MultiDisc', 'Unknown', 'Unsupported']);
        return item.Tags.find((t) => !skipTags.has(t)) || '';
    },

    // ── Trailer Playback ──────────────────────────────────────────────────────
    // Phase 1: button visibility, selection dialog, local trailer playback.
    // Phase 2: remote trailer via iframe (stub in _showRemoteTrailerPlayer).
    // ============================================================================

    /**
     * Evaluate whether the current item has any trailers and show/hide
     * the trailer button accordingly.
     *
     * Called immediately after the item is fetched, so no extra API round-trip
     * is needed — both `LocalTrailerCount` and `RemoteTrailers` are included
     * in the standard getItem response.
     */
    _updateTrailerButton() {
        const { local, remote } = this._playback().trailers;

        const btn = this.$('.trailer-btn');
        if (!btn) return;

        if (local || remote) {
            // Reveal the button and make it focusable
            btn.classList.remove('hidden');
            btn.setAttribute('tabindex', '0');

            // Let FocusManager know there is a new element in this section
            focusManager.invalidateCache('details-actions');
            // Re-evaluate mobile portrait 2-row balancing with the new trailer button
            this._balanceMobileActionRows();
        }
    }
};
