import { setPlayed } from '../../../core/MediaActions.js';
import { focusManager } from '../../../ui/FocusManager.js';
import FavoriteButton from '../../../components/FavoriteButton.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';
import { detailsIcons } from '../../../utils/Icons.js';

const log = logger.create('DetailsPage');

export const UserActions = {
    // ============================================================================

    _setupFavoriteButton() {
        const actionsContainer = this.$('#actions');
        if (!actionsContainer || !this._item) return;

        // Clean up previous FavoriteButton instance if present
        if (this._favBtn) {
            this._favBtn.destroy();
            this._favBtn = null;
        }

        // Initialize fresh FavoriteButton component
        this._favBtn = new FavoriteButton({
            itemId: this._item.Id,
            initialState: this._item.UserData?.IsFavorite,
            className: 'btn btn-icon favorite-btn',
            onChange: (isFav) => {
                if (!this._item.UserData) this._item.UserData = {};
                this._item.UserData.IsFavorite = isFav;
            }
        });

        // Remove any orphaned static or duplicate Favorite buttons from DOM
        const old = actionsContainer.querySelector('.favorite-btn');
        if (old) old.remove();

        // Mount the Favorite Button component into the action bar
        this._favBtn.mount(actionsContainer);

        if (this._favBtn.el) {
            this._favBtn.el.setAttribute('data-tooltip', i18n.t('Favorite') || 'Favorite');
            this._favBtn.el.setAttribute('tabindex', '0');
        }

        // Move Favorite Button BEFORE Audio, Subtitle, or More buttons if present
        const anchorBtn =
            actionsContainer.querySelector('.audio-btn') ||
            actionsContainer.querySelector('.subtitle-btn') ||
            actionsContainer.querySelector('.more-btn');
        if (anchorBtn && this._favBtn.el) {
            actionsContainer.insertBefore(this._favBtn.el, anchorBtn);
        }

        // Refresh focus cache so FocusManager sees the newly mounted button
        focusManager.invalidateCache('details-actions');
        // Re-evaluate mobile portrait 2-row balancing with mounted favorite button
        this._balanceMobileActionRows();
    },

    async _toggleWatched() {
        const isPlayed = this._item.UserData?.Played;
        const btn = this.$('.watched-btn');

        // Add pulse animation trigger
        if (btn) {
            btn.classList.remove('pulse-trigger');
            void btn.offsetWidth; // Force reflow
            btn.classList.add('pulse-trigger');

            // Remove after animation finishes (0.4s in CSS)
            setTimeout(() => btn.classList.remove('pulse-trigger'), 500);
        }

        try {
            await setPlayed(this._item, !isPlayed);
            if (btn) {
                btn.classList.toggle('active', !isPlayed);
                btn.innerHTML = isPlayed ? detailsIcons.watchedOutline : detailsIcons.watchedFilled;
            }
            this._refreshPlayedEpisode();
        } catch (error) {
            log.error('Failed to toggle watched', error);
        }
    },

    _refreshPlayedEpisode() {
        if (this._item?.Type === 'Episode' && this._item.SeriesId && this._item.SeasonId) {
            this._refreshMoreFromSeason();
        }
    },

    _refreshMoreFromSeason() {
        const list = this.$('#more-from-season-row');
        const section = this.$('#more-from-season-section');
        if (!list || !section) return;

        // Clear old virtual row so _loadMoreFromSeason renders fresh
        delete this._virtualRows?.['more-from-season-section'];

        // Re-render with current (now-patched) cached data
        list.innerHTML = '';
        this._loadMoreFromSeason();
    },

    async _resetProgress() {
        try {
            await setPlayed(this._item, false);
            this._refreshPlayedEpisode();

            // Refresh button visibility
            this._updateButtons();

            // CRITICAL: Invalidate focus cache so FocusManager knows Resume/Reset are gone
            // and Play button is now the primary focusable in this section.
            focusManager.invalidateCache('details-actions');

            // Force focus to Play button since Reset/Resume are now hidden
            const playBtn = this.$('.play-btn');
            if (playBtn) {
                requestAnimationFrame(() => {
                    focusManager.focusElement(playBtn);
                });
            }
        } catch (error) {
            log.error('Failed to reset progress', error);
        }
    }
};
