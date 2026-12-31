import { RichMetadataTable } from '../../../components/RichMetadataTable.js';
import { renderWatchProviders, watchProviderRegion } from '../../../utils/WatchProviders.js';
import BackdropManager from '../../../utils/BackdropManager.js';
import { storage } from '../../../utils/StorageService.js';
import { detailsIcons } from '../../../utils/Icons.js';
import { i18n } from '../../../utils/i18n.js';
import { router } from '../../../core/Router.js';
import { getOverviewClampClass } from '../../../utils/Utils.js';
import { logger } from '../../../utils/Logger.js';

import { escapeHtml } from './EscapeHtml.js';

const log = logger.create('SeerrDetailsPage');

export const DetailsHero = {
    _renderDetails() {
        const providersContainer = this.$('#watch-providers-container');
        if (providersContainer) {
            const showProviders = storage.getItem('pref:showWatchProviders') === 'true';
            providersContainer.classList.toggle('hidden', !showProviders);
            providersContainer.innerHTML = showProviders
                ? renderWatchProviders(
                      this._item.WatchProviders,
                      watchProviderRegion(storage.getItem('pref:watchProviderRegion')),
                      (key) => i18n.t(key),
                      i18n.currentLang
                  )
                : '';
        }

        const item = this._item;
        const runtimeMinutes = item.RunTimeTicks ? Math.round(item.RunTimeTicks / 600000000) : 0;
        const runtime = runtimeMinutes
            ? `${Math.floor(runtimeMinutes / 60) ? `${Math.floor(runtimeMinutes / 60)}h ` : ''}${runtimeMinutes % 60}m`
            : '';
        const formatCompactCurrency = (val) => {
            if (typeof val !== 'number' || val <= 0) return '';
            if (val >= 1e9) return `$${(val / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
            if (val >= 1e6) return `$${(val / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
            if (val >= 1e3) return `$${(val / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
            return `$${val}`;
        };

        const primaryMeta = [
            item.ProductionYear ? `<span class="meta-item">${item.ProductionYear}</span>` : '',
            runtime ? `<span class="meta-item">${runtime}</span>` : '',
            item.OfficialRating
                ? `<span class="meta-item meta-badge seerr-content-rating">${escapeHtml(item.OfficialRating)}</span>`
                : '',
            item.CommunityRating
                ? `<span class="meta-item seerr-rating-item seerr-tmdb-rating">${detailsIcons.tmdbRating} ${item.CommunityRating.toFixed(1)}</span>`
                : ''
        ]
            .filter(Boolean)
            .join('');

        const seasonsCount =
            item.NumberOfSeasons ||
            (Array.isArray(item.Seasons) ? item.Seasons.length : null) ||
            (Array.isArray(item.seasons) ? item.seasons.length : null);
        const seasonsLabel =
            (item.Type === 'Series' || this._mediaType === 'tv' || seasonsCount) && seasonsCount
                ? `${seasonsCount} ${seasonsCount === 1 ? i18n.t('Season') || 'Season' : i18n.t('HeaderSeasons') || 'Seasons'}`
                : '';

        const secondaryMeta = [
            this._statusBadgeMarkup(),
            seasonsLabel
                ? `<span class="meta-item seerr-meta-card seerr-seasons-badge">${escapeHtml(seasonsLabel)}</span>`
                : '',
            item.MediaStatus ? `<span class="meta-item seerr-meta-card">${escapeHtml(item.MediaStatus)}</span>` : '',
            item.ReleaseDate ? `<span class="meta-item seerr-meta-card">${escapeHtml(item.ReleaseDate)}</span>` : '',
            item.Budget
                ? `<span class="meta-item seerr-meta-card">Budget: ${formatCompactCurrency(item.Budget)}</span>`
                : '',
            item.Revenue
                ? `<span class="meta-item seerr-meta-card">Revenue: ${formatCompactCurrency(item.Revenue)}</span>`
                : ''
        ]
            .filter(Boolean)
            .join('');

        this.$('#hero-info').innerHTML = `
            <h1 class="details-title" style="max-width: 100%;">${escapeHtml(i18n.ensureBiDi(item.Name))}</h1>
            ${item.OriginalTitle ? `<h2 class="details-original-title">${escapeHtml(i18n.ensureBiDi(item.OriginalTitle))}</h2>` : ''}
            <div class="details-meta-row">${primaryMeta}</div>
            ${secondaryMeta ? `<div class="details-meta-row secondary-meta-row" style="margin-top: 6px;">${secondaryMeta}</div>` : ''}
        `;

        const overviewContainer = this.$('.details-overview');
        const overviewEl = this.$('#overview-text');
        let taglineEl = overviewContainer.querySelector('.details-tagline');
        if (!taglineEl && item.Tagline) {
            taglineEl = document.createElement('p');
            taglineEl.className = 'details-tagline';
            overviewContainer.insertBefore(taglineEl, overviewEl);
        }
        if (taglineEl) {
            taglineEl.textContent = item.Tagline || '';
            taglineEl.style.display = item.Tagline ? 'block' : 'none';
        }

        overviewEl.textContent = item.Overview || '';
        const clampClass = getOverviewClampClass();
        overviewEl.className = `overview-text ${clampClass}`;

        if (item._detailImageUrl) {
            const poster = document.createElement('img');
            poster.alt = item.Name || '';
            poster.addEventListener('load', () => poster.classList.add('loaded'));
            poster.src = item._detailImageUrl;
            this.$('#poster').appendChild(poster);
        }

        if (item._backdropUrl) BackdropManager.applyBackdrop(this.$('#backdrop'), item._backdropUrl);

        // Defaults to 'genres-studios-writers' to avoid hundreds of tag chips on low-end TV chips
        const richMetadataStyle =
            storage.getItem('pref:richMetadataStyle') ||
            (storage.getItem('pref:hideRichMetadata') === 'true' ? 'none' : 'genres-studios-writers');
        const isHidden = richMetadataStyle === 'none';

        this._richMetaTable = new RichMetadataTable({
            container: this.$('#rich-meta'),
            containerWrapper: this.$('#rich-meta-container'),
            onChipClick: (chip) => {
                const name = chip.dataset.name;
                const id = chip.dataset.id;
                const type = chip.dataset.type;
                const mediaType =
                    this._mediaType || this._item?._mediaType || (this.params.mediaType === 'tv' ? 'tv' : 'movie');

                log.info(`Selected Seerr metadata chip: type=${type}, name=${name}, id=${id}, mediaType=${mediaType}`);

                if (type === 'tags' || type === 'tag' || type === 'keywords') {
                    if (id) {
                        router.navigate(
                            `/library/seerr?seerrType=keyword&mediaType=${mediaType}&keywordId=${id}&name=${encodeURIComponent(name)}`
                        );
                    }
                } else if (type === 'genres' || type === 'genre') {
                    if (id) {
                        router.navigate(
                            `/library/seerr?seerrType=genre&mediaType=${mediaType}&genreId=${id}&name=${encodeURIComponent(name)}`
                        );
                    }
                } else if (type === 'studios' || type === 'studio') {
                    if (id) {
                        if (mediaType === 'tv') {
                            router.navigate(
                                `/library/seerr?seerrType=network&networkId=${id}&name=${encodeURIComponent(name)}`
                            );
                        } else {
                            router.navigate(
                                `/library/seerr?seerrType=studio&studioId=${id}&name=${encodeURIComponent(name)}`
                            );
                        }
                    }
                } else if (type === 'networks' || type === 'network') {
                    if (id) {
                        router.navigate(
                            `/library/seerr?seerrType=network&networkId=${id}&name=${encodeURIComponent(name)}`
                        );
                    }
                } else if (
                    type === 'productionteam' ||
                    type === 'production_team' ||
                    type === 'directors' ||
                    type === 'director' ||
                    type === 'writers' ||
                    type === 'writer' ||
                    type === 'crew' ||
                    type === 'person'
                ) {
                    // Navigate directly to the Seerr person details page for the selected crew/team member
                    let personId = id;

                    // Fallback: If person ID was missing on the chip element, look it up in normalized crew data
                    if (!personId && this._item) {
                        const rawCrew =
                            this._item.ProductionTeam ||
                            (this._item.credits && this._item.credits.crew) ||
                            this._item.crew ||
                            [];

                        const found = rawCrew.find((m) => {
                            const memberName = typeof m === 'string' ? m : m && (m.Name || m.name);
                            return memberName && memberName.trim().toLowerCase() === (name || '').trim().toLowerCase();
                        });

                        if (found && (found.Id || found.id)) {
                            personId = found.Id || found.id;
                        }
                    }

                    if (personId) {
                        log.info(
                            `Navigating to Seerr person details page for crew member: personId=${personId}, name=${name}`
                        );
                        router.navigate(`/seerr/person/${personId}`);
                    }
                }
            }
        });

        if (isHidden) {
            this._richMetaTable.render('');
        } else {
            const htmlParts = [];
            if (item.Genres && item.Genres.length > 0) {
                htmlParts.push(RichMetadataTable.createChipRow('Genres', item.Genres));
            }
            if (
                (richMetadataStyle === 'all' ||
                    richMetadataStyle === 'genres-studios' ||
                    richMetadataStyle === 'genres-studios-writers') &&
                item.Studios &&
                item.Studios.length > 0
            ) {
                htmlParts.push(RichMetadataTable.createChipRow('Studios', item.Studios));
            }
            if (
                (richMetadataStyle === 'all' ||
                    richMetadataStyle === 'genres-studios-writers' ||
                    richMetadataStyle === 'genres-writers') &&
                item.ProductionTeam &&
                item.ProductionTeam.length > 0
            ) {
                htmlParts.push(RichMetadataTable.createChipRow('ProductionTeam', item.ProductionTeam));
            }
            if (richMetadataStyle === 'all' && item.Tags && item.Tags.length > 0) {
                htmlParts.push(RichMetadataTable.createChipRow('Tags', item.Tags));
            }
            this._richMetaTable.render(htmlParts.join(''));
        }

        this._updateRequestButton();
        this._updateWatchlistButton();
        this._updateTrailerButton();
        this._updatePlayButton();

        this._heroFrame = requestAnimationFrame(() => {
            this.$('#details-info-col').classList.add('visible');
            this._checkOverviewTruncation();
        });
    },

    _renderRatings(ratings) {
        if (!ratings) return;
        const row = this.$('.details-meta-row');
        if (!row) return;

        const oldContainer = row.querySelector('.seerr-ratings-container');
        if (oldContainer) oldContainer.remove();

        const ratingItems = [];

        // 2. IMDb
        if (ratings.imdb && typeof ratings.imdb.criticsScore === 'number' && ratings.imdb.criticsScore > 0) {
            ratingItems.push(
                `<span class="meta-item seerr-rating-item" title="IMDb">${detailsIcons.imdbRating} ${ratings.imdb.criticsScore.toFixed(1)}</span>`
            );
        }

        // 3. Rotten Tomatoes Critics
        if (ratings.rt && typeof ratings.rt.criticsScore === 'number' && ratings.rt.criticsScore > 0) {
            ratingItems.push(
                `<span class="meta-item seerr-rating-item" title="Rotten Tomatoes Critics">${detailsIcons.rottenTomatoesFresh} ${ratings.rt.criticsScore}%</span>`
            );
        }

        // 4. Rotten Tomatoes Audience
        if (ratings.rt && typeof ratings.rt.audienceScore === 'number' && ratings.rt.audienceScore > 0) {
            ratingItems.push(
                `<span class="meta-item seerr-rating-item" title="Rotten Tomatoes Audience">${detailsIcons.rottenTomatoesAudience} ${ratings.rt.audienceScore}%</span>`
            );
        }

        if (ratingItems.length > 0) {
            const container = document.createElement('div');
            container.className = 'seerr-ratings-container';
            container.innerHTML = ratingItems.join('');

            const tmdbItem = row.querySelector('.seerr-tmdb-rating');
            if (tmdbItem && tmdbItem.nextSibling) {
                row.insertBefore(container, tmdbItem.nextSibling);
            } else {
                row.appendChild(container);
            }
        }
    }
};
