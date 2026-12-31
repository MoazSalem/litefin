import { renderBackdrop } from '../shared/DetailsBackdrop.js';
import { mediaLayoutClass, renderMediaHero } from '../media/MediaHero.js';
import { i18n } from '../../../utils/i18n.js';
import { storage } from '../../../utils/StorageService.js';
import { detailsIcons } from '../../../utils/Icons.js';

export const DetailsView = {
    render() {
        // Resolve initial layout class based on default / item layout
        const detailsLayout = this._getDetailsLayout();
        const layoutClass = mediaLayoutClass(detailsLayout);

        // Resolve action tooltips display mode (floating text default, name cards, or hidden)
        const tooltipMode = this._getActionTooltipsMode();
        // Hide tooltips class used for layout adjustments when tooltips are disabled
        const tooltipsClass = tooltipMode === 'hidden' ? 'tooltips-disabled' : '';
        // Modifier class indicating whether floating or card style is active
        const tooltipModeClass = `tooltip-mode-${tooltipMode}`;

        return `
            <div class="page details-page ${layoutClass} ${tooltipsClass} ${tooltipModeClass}">
                <!-- Backdrop -->
                ${renderBackdrop('backdrop')}
                <div class="details-content page-content">
                    ${renderMediaHero({
                        tooltipMode,
                        actions: `<button class="btn btn-primary play-btn" tabindex="0" data-tooltip="${i18n.t('Play')}">
                                    ${detailsIcons.play}
                                    <span data-i18n="Play">Play</span>
                                </button>
                                <button class="btn btn-secondary resume-btn hidden" tabindex="-1" data-tooltip="${i18n.t('ResumePlayback') || 'Resume Playback'}">
                                    <span data-i18n="ResumePlayback">Resume Playback</span>
                                </button>
                                <!-- Adjacent Episode Navigation (Visible on Episode Details pages) -->
                                <button class="btn btn-icon prev-episode-btn hidden" tabindex="-1" aria-label="${i18n.t('PreviousEpisode') || 'Previous Episode'}" data-tooltip="${i18n.t('PreviousEpisode') || 'Previous Episode'}">
                                    ${detailsIcons.previousEpisode}
                                </button>
                                <button class="btn btn-icon next-episode-btn hidden" tabindex="-1" aria-label="${i18n.t('NextEpisode') || 'Next Episode'}" data-tooltip="${i18n.t('NextEpisode') || 'Next Episode'}">
                                    ${detailsIcons.nextEpisode}
                                </button>
                                <button class="btn btn-icon reset-btn hidden" tabindex="-1" aria-label="${i18n.t('ResetProgress')}" data-tooltip="${i18n.t('ResetProgress')}">
                                    ${detailsIcons.reset}
                                </button>
                                <button class="btn btn-icon ghost-btn hidden" tabindex="-1" aria-label="${i18n.t('GhostMode') || 'Ghost Mode'}" data-tooltip="${i18n.t('GhostMode') || 'Ghost Mode'}">
                                    ${detailsIcons.ghost}
                                </button>
                                <!-- Trailer button — shown only when item has local or remote trailers.
                                     Visibility is set dynamically by _updateTrailerButton() after load. -->
                                <button class="btn btn-icon trailer-btn hidden" tabindex="-1" aria-label="${i18n.t('WatchTrailer') || 'Watch Trailer'}" data-tooltip="${i18n.t('WatchTrailer') || 'Watch Trailer'}">
                                    ${detailsIcons.trailer}
                                </button>
                                <button class="btn btn-icon shuffle-btn hidden" tabindex="-1" aria-label="${i18n.t('Shuffle')}" data-tooltip="${i18n.t('Shuffle')}">
                                    ${detailsIcons.shuffle}
                                </button>
                                <button class="btn btn-icon watched-btn" tabindex="0" aria-label="${i18n.t('MarkWatched')}" data-tooltip="${i18n.t('MarkWatched')}">
                                    ${detailsIcons.watchedOutline}
                                </button>
                                <!-- Favorite Button Injected Here -->
                                <button class="btn btn-icon audio-btn" tabindex="0" aria-label="${i18n.t('AudioTracks')}" data-tooltip="${i18n.t('AudioTracks')}">
                                    ${detailsIcons.audio}
                                </button>
                                <button class="btn btn-icon subtitle-btn" tabindex="0" aria-label="${i18n.t('SubtitleTracks')}" data-tooltip="${i18n.t('SubtitleTracks')}">
                                    ${detailsIcons.subtitle}
                                </button>
                                <button class="btn btn-icon more-btn" tabindex="0" aria-label="${i18n.t('MoreOptions')}" data-tooltip="${i18n.t('MoreOptions')}">
                                    ${detailsIcons.more}
                                </button>`
                    })}

                    <!-- Rich Metadata (Genres, People, Studios, Tags) -->
                    <!-- Note: NOT marked as media-row to prevent aggressive 700px top-snapping on focus -->
                    <div id="rich-meta-container">
                        <div class="details-rich-meta" id="rich-meta" tabindex="0"></div>
                    </div>

                    <!-- Collection Movies (BoxSet) -->
                    <section class="details-collection-movies media-row hidden" id="collection-movies-section">
                        <h2 class="row-title" data-i18n="Movies">Movies</h2>
                        <div class="collection-row row-items" id="collection-movies-row"></div>
                    </section>

                    <!-- Collection Shows (BoxSet) -->
                    <section class="details-collection-shows media-row hidden" id="collection-shows-section">
                        <h2 class="row-title" data-i18n="Series">TV Shows</h2>
                        <div class="collection-row row-items" id="collection-shows-row"></div>
                    </section>

                    <!-- Collection Episodes (BoxSet) -->
                    <section class="details-collection-episodes media-row hidden" id="collection-episodes-section">
                        <h2 class="row-title" data-i18n="Episodes">Episodes</h2>
                        <div class="collection-row row-items" id="collection-episodes-row"></div>
                    </section>

                    <!-- Collection Videos (BoxSet) -->
                    <section class="details-collection-videos media-row hidden" id="collection-videos-section">
                        <h2 class="row-title" data-i18n="Videos">Videos</h2>
                        <div class="collection-row row-items" id="collection-videos-row"></div>
                    </section>

                    <!-- Collection Albums (BoxSet) -->
                    <section class="details-collection-albums media-row hidden" id="collection-albums-section">
                        <h2 class="row-title" data-i18n="Albums">Albums</h2>
                        <div class="collection-row row-items" id="collection-albums-row"></div>
                    </section>

                    <!-- Collection Books (BoxSet) -->
                    <section class="details-collection-books media-row hidden" id="collection-books-section">
                        <h2 class="row-title" data-i18n="Books">Books</h2>
                        <div class="collection-row row-items" id="collection-books-row"></div>
                    </section>

                    <!-- Sub-Collections (BoxSet) -->
                    <section class="details-collection-subcollections media-row hidden" id="collection-subcollections-section">
                        <h2 class="row-title" data-i18n="Collections">Collections</h2>
                        <div class="collection-row row-items" id="collection-subcollections-row"></div>
                    </section>

                    <!-- Collection Other Items (BoxSet) -->
                    <section class="details-collection-other media-row hidden" id="collection-other-section">
                        <h2 class="row-title" data-i18n="HeaderOtherItems">Other Items</h2>
                        <div class="collection-row row-items" id="collection-other-row"></div>
                    </section>

                    <!-- Playlist Items — shown when viewing a Playlist type item.
                         Uses a landscape MediaGrid to handle the mixed content (movies,
                         episodes, music videos) that playlists can contain. -->
                    <section class="details-playlist-items media-row hidden" id="playlist-items-section">
                        <h2 class="row-title" id="playlist-items-title" data-i18n="PlaylistItems">Items</h2>
                        <div class="playlist-items-list" id="playlist-items-list"></div>
                    </section>

                    <!-- Next Up (for series) -->
                    <section class="details-next-up media-row hidden" id="next-up-section">
                        <h2 class="row-title" data-i18n="NextUp">Next Up</h2>
                        <div class="next-up-row row-items" id="next-up-row"></div>
                    </section>

                    <!-- Seasons (for series) -->
                    <section class="details-seasons media-row hidden" id="seasons-section">
                        <h2 class="row-title" data-i18n="HeaderSeasons">Seasons</h2>
                        <div class="seasons-row" id="seasons-row"></div>
                    </section>

                    <!-- Episodes (for season/series) -->
                    <section class="details-episodes media-row hidden" id="episodes-section">
                        <h2 class="row-title" data-i18n="Episodes">Episodes</h2>
                        <div class="episodes-list" id="episodes-list"></div>
                    </section>

                    <!-- More from Season (for episodes) -->
                    <section class="details-season-episodes media-row hidden" id="more-from-season-section">
                        <h2 class="row-title" id="more-from-season-title" data-i18n="HeaderMoreFromSeason">More from Season</h2>
                        <div class="season-episodes-row row-items" id="more-from-season-row"></div>
                    </section>

                    <!-- Additional Parts (Multi-part movies/videos) -->
                    <section class="details-additional-parts media-row hidden" id="additional-parts-section">
                        <h2 class="row-title" data-i18n="AdditionalParts">Additional Parts</h2>
                        <div class="additional-parts-row row-items" id="additional-parts-row"></div>
                    </section>

                    <!-- Cast & Crew -->
                    <section class="details-people media-row hidden" id="people-section">
                        <h2 class="row-title" data-i18n="HeaderCastAndCrew">Cast & Crew</h2>
                        <div class="people-row row-items" id="people-row"></div>
                    </section>

                    <!-- Special Features -->
                    <section class="details-special-features media-row hidden" id="special-features-section">
                        <h2 class="row-title" data-i18n="SpecialFeatures">Special Features</h2>
                        <div class="special-features-row row-items" id="special-features-row"></div>
                    </section>

                    <!-- Songs (for albums) -->
                    <section class="details-songs media-row hidden" id="songs-section">
                        <h2 class="row-title songs-title" data-i18n="Songs">Songs</h2>
                        <div class="songs-list" id="songs-list"></div>
                    </section>

                    <!-- Artists (for music/albums) -->
                    <section class="details-artists media-row hidden" id="artists-section">
                        <h2 class="row-title" data-i18n="Artists">Artists</h2>
                        <div class="artists-row row-items" id="artists-row"></div>
                    </section>

                    <!-- Guest Stars (for episodes) -->
                    <section class="details-guest-stars media-row hidden" id="guest-stars-section">
                        <h2 class="row-title" data-i18n="HeaderGuestCast">Guest Stars</h2>
                        <div class="guest-stars-row row-items" id="guest-stars-row"></div>
                    </section>

                    <!-- Collections this item belongs to -->
                    <section class="details-item-collections media-row hidden" id="item-collections-section">
                        <h2 class="row-title" data-i18n="Collections">Collections</h2>
                        <div class="item-collections-row row-items" id="item-collections-row"></div>
                    </section>

                    <!-- Similar items -->
                    <section class="details-similar media-row hidden" id="similar-section">
                        <h2 class="row-title" data-i18n="HeaderMoreLikeThis">More Like This</h2>
                        <div class="similar-row" id="similar-row"></div>
                    </section>

                    <!-- Seerr Recommendations -->
                    <section class="details-seerr-recommendations media-row hidden" id="seerr-recommendations-section">
                        <h2 class="row-title" data-i18n="SeerrRecommendations">${i18n.t('SeerrRecommendations')}</h2>
                        <div class="seerr-recommendations-row" id="seerr-recommendations-row"></div>
                    </section>
                </div>


            </div>
        `;
    },

    /**
     * Resolves the active layout mode based on the media item type.
     * Seasons and Episodes can have an independent layout mode configured.
     *
     * @param {Object} [item] - The media item if available
     * @returns {string} Layout mode identifier ('posterLeft', 'posterRight', 'backdropMinimal', 'backdropLeft')
     */
    _getDetailsLayout(item = this._item) {
        // Differentiate between Season/Episode items and Movies/Series
        const isSeasonOrEpisode = item && (item.Type === 'Season' || item.Type === 'Episode');
        if (isSeasonOrEpisode) {
            // Check for dedicated Season/Episode layout preference with fallback to general details layout
            return (
                storage.getItem('pref:seasonEpisodeDetailsLayout') ||
                storage.getItem('pref:detailsLayout') ||
                'posterLeft'
            );
        }
        // General layout preference used for Movies, Series, BoxSets, etc.
        return storage.getItem('pref:detailsLayout') || 'posterLeft';
    },

    /**
     * Updates the page container classes to reflect the layout mode
     * configured for the current media item type.
     */
    _updateLayoutClasses() {
        // Locate page container element
        const pageEl = this.el || this.$('.details-page');
        if (!pageEl) return;

        // Determine layout based on current item
        const detailsLayout = this._getDetailsLayout(this._item);

        // Remove all layout variant classes
        pageEl.classList.remove(
            'layout-poster-left',
            'layout-poster-right',
            'layout-backdrop-minimal',
            'layout-backdrop-left'
        );

        // Map layout identifier to CSS class
        const layoutClass = mediaLayoutClass(detailsLayout);

        // Apply updated layout class
        pageEl.classList.add(layoutClass);
    }
};
