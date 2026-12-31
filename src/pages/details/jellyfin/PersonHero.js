import { firstBlurHash, mountPoster } from './Poster.js';
import { showBiography, updateBiographyFocus } from '../person/PersonBiography.js';
import { api } from '../../../api/index.js';
import { router } from '../../../core/Router.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { imageService } from '../../../utils/ImageService.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import FavoriteButton from '../../../components/FavoriteButton.js';
import { seerr } from '../../../api/seerrClient.js';
import DescriptionModal from '../../../components/DescriptionModal.js';
import BackdropManager from '../../../utils/BackdropManager.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { detailsIcons } from '../../../utils/Icons.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('PersonPage');

export const PersonHero = {
    _setSmartBackdrop() {
        const backdropEl = this.$('#person-backdrop');
        if (!backdropEl) return;

        // Use smart backdrop logic from manager.
        // In artist mode this._items is not populated, so we pass an empty array
        // for graceful degradation (the artist's own poster/backdrop will be used if available).
        const backdropUrl = BackdropManager.getPersonBackdropUrl(this._person, this._items || []);

        const backdropBlurHash = firstBlurHash(this._person.ImageBlurHashes?.Backdrop);

        if (backdropUrl) {
            BackdropManager.applyBackdrop(backdropEl, backdropUrl, backdropBlurHash);
        }
    },

    async _renderPersonInfo() {
        const p = this._person;

        // Render Favorite Button
        const favContainer = this.$('#person-fav-actions');
        log.debug('Rendering Favorite Button', {
            containerFound: !!favContainer,
            personId: p.Id,
            isFavorite: p.UserData?.IsFavorite
        });

        if (favContainer) {
            // Destroy existing favorite button
            if (this._favBtn) this._favBtn.destroy();

            this._favBtn = new FavoriteButton({
                itemId: p.Id,
                initialState: p.UserData?.IsFavorite,
                onChange: (isFav) => {
                    // Update local model
                    if (!p.UserData) p.UserData = {};
                    p.UserData.IsFavorite = isFav;
                }
            });

            // Clear container and mount Favorite Button
            favContainer.innerHTML = '';
            favContainer.style.display = 'flex'; // FORCE display
            this._favBtn.mount(favContainer);
            if (this._favBtn.el) {
                this._favBtn.el.setAttribute('data-tooltip', i18n.t('Favorite') || 'Favorite');
            }

            // Append tooltip bar to favContainer synchronously before any async operations
            let tooltipBar = favContainer.querySelector('#action-tooltip-bar');
            if (!tooltipBar) {
                const tooltipMode = this._getActionTooltipsMode();
                tooltipBar = document.createElement('div');
                tooltipBar.className = `action-btn-tooltip-bar style-${tooltipMode}`;
                tooltipBar.id = 'action-tooltip-bar';
                tooltipBar.innerHTML = `<span class="action-btn-tooltip-text" id="action-tooltip-text"></span>`;
                favContainer.appendChild(tooltipBar);
            }

            // Trigger immediate tooltip evaluation for the mounted buttons
            this._onFocusChangedForTooltip?.(document.activeElement);

            // Mount Seerr rounded button beside the favorite button if Seerr is configured and TMDB ID is present
            const tmdbPersonId = p.ProviderIds?.Tmdb || p.ProviderIds?.tmdb || p.ProviderIds?.TMDB;
            const isSeerrAvailable = await seerr.isAvailable();
            if (this._isDestroyed) return;
            if (isSeerrAvailable && tmdbPersonId) {
                const seerrBtn = document.createElement('button');
                seerrBtn.className = 'btn btn-icon btn-seerr focusable';
                seerrBtn.id = 'btn-person-seerr';
                seerrBtn.setAttribute('title', i18n.t('SeerrDetails') || 'Seerr Details');
                seerrBtn.setAttribute('aria-label', i18n.t('SeerrDetails') || 'Seerr Details');
                seerrBtn.setAttribute('data-tooltip', i18n.t('SeerrDetails') || 'Seerr Details');
                seerrBtn.setAttribute('tabindex', '0');
                seerrBtn.innerHTML = `
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="28" height="28">
                        <path fill="currentColor" fill-rule="evenodd" d="M256 0C114.6 0 0 114.6 0 256s114.6 256 256 256s256-114.6 256-256S397.4 0 256 0M64 256c0 11.8-9.6 21.3-21.3 21.3c-11.8 0-21.3-9.6-21.3-21.3c-.1-129.6 105-234.7 234.6-234.7c11.8 0 21.3 9.6 21.3 21.3c0 11.8-9.5 21.4-21.3 21.4c-106 0-192 86-192 192m224.1 191.9c-88.4 0-160-71.6-160-160c0-1.3 0-2.7.1-4c-.1-2.2-.2-4.4-.2-6.6c0-15.3 2.3-30.1 6.6-44c11.7 25.9 37.8 44 68.1 44c41.2 0 74.7-33.4 74.7-74.7c0-30.3-18-56.4-44-68.1c13.9-4.3 28.7-6.6 44-6.6c2.1 0 4.3.1 6.4.2c-.4 0-.7 0-1.1-.1c1.8-.1 3.6-.1 5.4-.1c88.4 0 160 71.6 160 160s-71.6 160-160 160"/>
                    </svg>
                `;

                seerrBtn.onclick = (e) => {
                    e.stopPropagation();
                    router.navigate(`/seerr/person/${tmdbPersonId}`);
                };

                // Insert seerrBtn BEFORE tooltipBar so tooltipBar stays at the end of the container
                if (tooltipBar && tooltipBar.parentNode === favContainer) {
                    favContainer.insertBefore(seerrBtn, tooltipBar);
                } else {
                    favContainer.appendChild(seerrBtn);
                }
            }

            // ────────────────────────────────────────────────────────────
            // 3. Mount 3-dots More Options button for administrators
            // ────────────────────────────────────────────────────────────
            // Ensure user policy & session information is loaded to verify administrative rights
            if (!this._currentUser) {
                this._currentUser = state.get('user:data');
            }

            // Only administrators have permissions to refresh metadata or edit/replace artwork
            const isAdmin = !!this._currentUser?.Policy?.IsAdministrator;
            if (isAdmin) {
                // Instantiate the circular more-options icon action button
                const moreBtn = document.createElement('button');
                moreBtn.className = 'btn btn-icon more-btn focusable';
                moreBtn.id = 'btn-person-more';
                moreBtn.setAttribute('title', i18n.t('MoreOptions') || 'More Options');
                moreBtn.setAttribute('aria-label', i18n.t('MoreOptions') || 'More Options');
                moreBtn.setAttribute('data-tooltip', i18n.t('MoreOptions') || 'More Options');
                moreBtn.setAttribute('tabindex', '0');
                moreBtn.innerHTML = detailsIcons.more;

                // Handle activation events with debounce protection to prevent double-modal triggers
                let lastActivateTime = 0;
                const handleMoreActivate = (e) => {
                    const now = Date.now();
                    if (now - lastActivateTime < 400) return;
                    lastActivateTime = now;

                    if (e) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                    this._showMoreOptionsModal(this._personId);
                };

                // Support both mouse/touch and keyboard/remote focus click triggers
                moreBtn.addEventListener('mousedown', handleMoreActivate);
                moreBtn.addEventListener('click', handleMoreActivate);

                // Insert moreBtn before tooltipBar so tooltip positioning logic remains consistent
                if (tooltipBar && tooltipBar.parentNode === favContainer) {
                    favContainer.insertBefore(moreBtn, tooltipBar);
                } else {
                    favContainer.appendChild(moreBtn);
                }
            }

            // Wait for next frame to ensure DOM is ready
            requestAnimationFrame(() => {
                if (this._isDestroyed || !this._favBtn) return;
                focusManager.invalidateCache('person-fav-actions');
                log.debug('Action buttons cache invalidated. Button offsetParent:', this._favBtn.el?.offsetParent);
            });
            log.debug('Action buttons mounted');
        } else {
            log.error('Could not find #person-fav-actions container');
        }

        // Name
        const nameEl = this.$('#person-name');
        if (nameEl) nameEl.textContent = p.Name;

        // Poster
        const posterContainer = this.$('#person-poster');
        const isArtist = p.Type === 'MusicArtist' || p.Type === 'Artist';

        // Add square class if it's a music artist
        if (posterContainer) {
            if (isArtist) {
                posterContainer.classList.add('square');
            } else {
                posterContainer.classList.remove('square');
            }
        }

        const fallbackHtml = CardRenderer.getFallbackHtml(p, false);

        if (posterContainer) {
            // Check both ImageTags.Primary and PrimaryImageTag on the person payload
            const primaryTag = p.ImageTags?.Primary || p.PrimaryImageTag;

            if (primaryTag || isArtist) {
                // Compute resolution parameters using the details poster profile
                const params = imageService.getParams('details-poster');
                const posterUrl = api.getImageUrl(p.Id, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    ...(primaryTag ? { tag: primaryTag } : {})
                });

                posterContainer.innerHTML = '';
                mountPoster(posterContainer, posterUrl, {
                    name: p.Name,
                    hashes: p.ImageBlurHashes?.Primary,
                    fallback: () => fallbackHtml,
                    log,
                    kind: 'person'
                });
            } else {
                posterContainer.innerHTML = fallbackHtml;
            }
        }

        // Meta (Born / Death / Place)
        const metaEl = this.$('#person-meta');
        if (metaEl) {
            const parts = [];

            if (p.PremiereDate) {
                try {
                    const born = new Date(p.PremiereDate).getFullYear();
                    parts.push(i18n.t('BirthDateValue', [born]));
                } catch (e) {}
            }

            if (p.EndDate) {
                try {
                    const died = new Date(p.EndDate).getFullYear();
                    parts.push(i18n.t('DeathDateValue', [died]));
                } catch (e) {}
            }

            if (p.ProductionLocations && p.ProductionLocations.length > 0) {
                parts.push(i18n.t('BirthPlaceValue', [p.ProductionLocations[0]]));
            }

            metaEl.textContent = parts.join(' • ');
        }

        showBiography(this, p.Overview || '', { html: true });
    },

    /**
     * ============================================================================
     * Truncation Handling & See More Button Bindings
     * ============================================================================
     * Checks if the biography/overview text length exceeds the container bounds
     * (e.g., clientHeight is less than scrollHeight). If so, we reveal the "Show More"
     * button, register a focus zone, and bind an event listener to toggle expansion.
     * ============================================================================
     */
    _checkOverviewTruncation() {
        updateBiographyFocus(this, 'person-fav-actions', () => {
            if (!this._person) return;

            DescriptionModal.show(
                {
                    title: this._person.Name,
                    overview: this._person.Overview
                },
                this
            );
        });
    }
};
