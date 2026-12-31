import { router } from '../../../core/Router.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';
import { timeManager } from '../../../utils/TimeManager.js';
import { shouldShowScore } from '../../../utils/visibility.js';
import { storage } from '../../../utils/StorageService.js';
import { formatDate } from '../../../utils/TimeUtils.js';
import { detailsIcons } from '../../../utils/Icons.js';
import { escapeHtml, getOverviewClampClass } from '../../../utils/Utils.js';

const log = logger.create('DetailsPage');

export const DetailsHero = {
    _renderHeroText() {
        const item = this._item;

        // Build meta items (Year, Runtime, Ratings)
        const year = item.ProductionYear || '';

        let runtimeText = '';
        let endsAtText = '';

        if (item.Type === 'Photo') {
            if (item.Width && item.Height) {
                runtimeText = `${item.Width} × ${item.Height}`;
            }
        } else if (item.RunTimeTicks) {
            const totalMinutes = Math.round(item.RunTimeTicks / 600000000);
            const hours = Math.floor(totalMinutes / 60);
            const minutes = totalMinutes % 60;
            runtimeText = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;

            // Ends At
            // Use timeManager.now() so offline Tizen/WebOS TVs accurately reflect local time
            const endTime = new Date(timeManager.now().getTime() + item.RunTimeTicks / 10000);
            const timeString = i18n.formatLocalTime(endTime);
            endsAtText = i18n.t('EndsAtValue', [timeString]);
        }

        const rating = item.OfficialRating;
        const starRating =
            item.CommunityRating && shouldShowScore(item)
                ? `${detailsIcons.ratingStar}${item.CommunityRating.toFixed(1)}`
                : '';
        const criticScore = item.CriticRating
            ? String(item.CriticRating).endsWith('%')
                ? item.CriticRating
                : `${Math.round(item.CriticRating)}%`
            : '';
        const criticRating =
            item.CriticRating && shouldShowScore(item) ? `${detailsIcons.rottenTomatoesFresh}${criticScore}` : '';

        const isGameItem = this._isGame(item);
        const gamePlatform = isGameItem ? this._getGamePlatformTag(item) : '';
        const ttbRaw = isGameItem && item.ProviderIds ? item.ProviderIds.IgdbTTB : null;
        let ttbLabel = '';
        if (ttbRaw) {
            const parts = ttbRaw.split(',');
            const map = {};
            parts.forEach((p) => {
                if (p.length > 1) map[p[0]] = p.substring(1);
            });
            if (map.M) ttbLabel = `Main: ${map.M}h`;
            else if (map.H) ttbLabel = `Main+Extras: ${map.H}h`;
            else if (map.C) ttbLabel = `Completionist: ${map.C}h`;
        }

        let metaHtml = '';
        if (gamePlatform)
            metaHtml += `<span class="meta-item meta-badge game-platform-pill">${escapeHtml(gamePlatform)}</span>`;
        if (ttbLabel) metaHtml += `<span class="meta-item meta-badge game-ttb-pill">${escapeHtml(ttbLabel)}</span>`;
        if (year) metaHtml += `<span class="meta-item">${year}</span>`;
        if (runtimeText) metaHtml += `<span class="meta-item">${runtimeText}</span>`;
        if (rating) metaHtml += `<span class="meta-item meta-badge">${rating}</span>`;
        if (starRating) metaHtml += `<span class="meta-item meta-star">${starRating}</span>`;
        if (criticRating) metaHtml += `<span class="meta-item meta-tomato">${criticRating}</span>`;
        if (endsAtText) metaHtml += `<span class="meta-item meta-ends-at">${endsAtText}</span>`;

        // --- Added & Aired Dates ---
        // Retrieve merged dates display setting with graceful fallback to legacy preferences
        let showDatesMode = storage.getItem('pref:showDates');
        if (!showDatesMode) {
            const addedLegacy = storage.getItem('pref:showAddedDate') === 'true';
            const airedLegacy = storage.getItem('pref:showDateAired') === 'true';
            if (addedLegacy && airedLegacy) {
                showDatesMode = 'both';
            } else if (addedLegacy) {
                showDatesMode = 'added';
            } else if (airedLegacy) {
                showDatesMode = 'aired';
            } else {
                showDatesMode = 'none';
            }
        }

        const includeYear = storage.getItem('pref:showDatesIncludeYear') === 'true';

        let addedText = '';
        if ((showDatesMode === 'both' || showDatesMode === 'added') && item.DateCreated) {
            const formatted = formatDate(item.DateCreated, { includeYear });
            if (formatted) {
                addedText = `${i18n.t('Added') || 'Added'} ${formatted}`;
            }
        }

        let airedText = '';
        if ((showDatesMode === 'both' || showDatesMode === 'aired') && item.PremiereDate) {
            const formatted = formatDate(item.PremiereDate, { includeYear });
            if (formatted) {
                airedText = `${i18n.t('Aired') || 'Aired'} ${formatted}`;
            }
        }

        // Combine added and aired dates with an interpunct delimiter if both are visible
        let datesFormattedString = '';
        if (addedText && airedText) {
            datesFormattedString = `${addedText} · ${airedText}`;
        } else if (addedText) {
            datesFormattedString = addedText;
        } else if (airedText) {
            datesFormattedString = airedText;
        }

        if (datesFormattedString) {
            metaHtml += `<span class="meta-item meta-item-dates">${datesFormattedString}</span>`;
        }
        let titleStyle = storage.getItem('pref:detailsTitleStyle') || 'both';
        const detailsLayout = this._getDetailsLayout(item);
        if (detailsLayout === 'backdropMinimal' || detailsLayout === 'backdropLeft') {
            titleStyle = 'logo-only';
        }

        // Retrieve and check for logo references using Jellyfin image tags.
        // Determines if a localized image tag or series/parent image tag is available.
        const logoTag = item.ImageTags?.Logo || item.ParentLogoImageTag;
        const logoItemId = item.ImageTags?.Logo ? item.Id : item.ParentLogoItemId || item.SeriesId;
        const hasLogo = !!(logoItemId && logoTag);

        // Control flags for rendering logo and text title dynamically.
        let showLogo = false;
        let showTitle = true;
        let logoClass = 'details-logo';

        // Apply chosen Title Display Style preference with elegant fallbacks.
        if (titleStyle === 'text-only') {
            // Completely hide the logo and force text title display.
            showLogo = false;
            showTitle = true;
        } else if (titleStyle === 'logo-only' && hasLogo) {
            // Display only the logo icon and hide the text title.
            // Assign a completely separate details-title-logo CSS class.
            // This prevents inheriting any absolute alignment styling from details-logo.
            showLogo = true;
            showTitle = false;
            logoClass = 'details-title-logo';
        } else {
            // Default option ('both'): render both if a logo exists.
            // Fall back to this mode if 'logo-only' was chosen but no logo image exists for this item.
            showLogo = hasLogo;
            showTitle = true;
            logoClass = 'details-logo';
        }

        // Retrieve setting to hide the original language title on the details page.
        // It defaults to 'false' (off), so it's shown unless explicitly toggled to 'true'.
        const hideOriginalTitle = storage.getItem('pref:hideOriginalTitle') === 'true';

        const isSeason = item.Type === 'Season';
        const displayTitle = i18n.ensureBiDi(isSeason ? item.SeriesName || item.Name : item.Name);

        // Define display subtitle (original title) based on settings.
        // Season titles are unaffected; we only hide original titles for movies/shows when configured.
        const displaySubtitle = i18n.ensureBiDi(
            isSeason
                ? item.Name
                : !hideOriginalTitle && item.OriginalTitle && item.OriginalTitle !== item.Name
                  ? item.OriginalTitle
                  : ''
        );

        // Build the dynamic inner HTML for the hero-info block.
        let heroHtml = '';

        // If enabled, prepend the logo container div at the top of the header info.
        if (showLogo) {
            heroHtml += `<div id="details-logo" class="${logoClass}"></div>`;
        }

        // If enabled, append the h1 details title.
        if (showTitle) {
            // If there is no logo displayed, style the title to span the full width of the container.
            const titleStyleAttr = !showLogo ? 'style="max-width: 100%;"' : '';
            heroHtml += `<h1 class="details-title" ${titleStyleAttr}>${escapeHtml(displayTitle)}</h1>`;
        }

        // Add the subtitle element underneath if present.
        if (displaySubtitle && displaySubtitle !== displayTitle) {
            heroHtml += `<h2 class="details-original-title">${escapeHtml(displaySubtitle)}</h2>`;
        }

        // Render episode season/number details for TV episodes.
        if (item.Type === 'Episode') {
            // When in 'logo-only' mode with a logo, the main header visual is the Series Logo.
            // Since the text title (Episode Name) is hidden, we dynamically swap the subtitle
            // text from showing the Series Name to showing the Episode Name (item.Name).
            // Under any other mode (where text title is shown as the header), we keep
            // the classic 'SxxExx - Series Name' pattern.
            const showLogoAsTitle = titleStyle === 'logo-only' && hasLogo;

            // Format the episode identification string (SxxExx)
            const seasonPrefix = `S${(item.ParentIndexNumber || 0).toString().padStart(2, '0')}`;
            const episodePrefix = `E${(item.IndexNumber || 0).toString().padStart(2, '0')}`;

            // Construct the final display string based on layout preferences
            const subtitleText = showLogoAsTitle
                ? `${seasonPrefix}${episodePrefix} - ${item.Name}`
                : `${seasonPrefix}${episodePrefix} - ${item.SeriesName}`;

            const useSecondaryColor = storage.getItem('pref:secondaryTitleSecondaryColor') !== 'false';
            const colorClass = useSecondaryColor ? 'secondary-color' : '';

            heroHtml += `<p class="details-episode-info clickable-subtitle ${colorClass}" id="episode-subtitle-link">${escapeHtml(i18n.ensureBiDi(subtitleText))}</p>`;
        }

        // Conditionally construct technical details badges row if enabled by user settings
        let techHtml = '';
        if (storage.getItem('pref:showTechnicalDetails') !== 'false') {
            techHtml = this._renderTechnicalDetails();
        }

        // Render anime content and audio classification badges for hero header
        const heroAnimeBadgesHtml = this._renderHeroAnimeBadges();

        // Finish appending standard metadata row and technical specifications.
        heroHtml += `
            <div class="details-meta-row">
                ${metaHtml}
                ${heroAnimeBadgesHtml}
            </div>
            ${techHtml}
        `;

        const heroInfoContainer = this.$('#hero-info');
        if (heroInfoContainer) {
            heroInfoContainer.innerHTML = heroHtml;
        }

        // Bind clickable subtitle if present
        const subtitleLink = this.$('#episode-subtitle-link');
        if (subtitleLink && item.SeriesId) {
            subtitleLink.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                log.info('Navigating to series via subtitle link:', item.SeriesId);
                router.navigate(`/details/${item.SeriesId}`);
            };
        }

        // Overview
        const overviewEl = this.$('.overview-text');

        // Tagline
        const tagline = item.Taglines && item.Taglines.length > 0 ? item.Taglines[0] : '';

        // Find or create tagline element
        let taglineEl = this.$('.details-tagline');
        const overviewContainer = this.$('.details-overview');
        if (!taglineEl && tagline && overviewContainer) {
            taglineEl = document.createElement('p');
            taglineEl.className = 'details-tagline';
            // Insert before the overview text when available, otherwise append
            if (overviewEl) {
                overviewContainer.insertBefore(taglineEl, overviewEl);
            } else {
                overviewContainer.appendChild(taglineEl);
            }
        }

        if (taglineEl) {
            taglineEl.textContent = tagline;
            taglineEl.style.display = tagline ? 'block' : 'none';
        }

        if (overviewEl) {
            overviewEl.innerHTML = item.Overview || '';
            overviewEl.querySelectorAll('a').forEach((anchor) => anchor.setAttribute('tabindex', '-1'));

            // Reset overview element styling with user-selected line clamp setting
            const clampClass = getOverviewClampClass();
            overviewEl.className = `overview-text ${clampClass}`;
        }

        const seeMoreBtn = this.$('.see-more-btn');
        if (seeMoreBtn) {
            seeMoreBtn.style.display = 'none';
        }

        // Reveal columns
        const detailsInfoCol = this.$('.details-info-col');
        if (detailsInfoCol) {
            requestAnimationFrame(() => {
                detailsInfoCol.classList.add('visible');
                this._checkOverviewTruncation();
            });
        }

        // Update buttons based on state
        this._updateButtons();
    }
};
