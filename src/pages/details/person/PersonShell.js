import { i18n } from '../../../utils/i18n.js';
import { getOverviewClampClass, getOverviewButtonText, shouldAlwaysShowOverviewButton } from '../../../utils/Utils.js';
import { renderBackdrop } from '../shared/DetailsBackdrop.js';

/** Only the library supplies an actions row and a named switcher container. */
export function renderPersonShell({ classes = '', actions = '', switcherId = '' } = {}) {
    return `
        <div class="page person-page${classes}" id="person-page">
            <!-- Backdrop -->
            ${renderBackdrop('person-backdrop')}

            <div class="page-content">
                <div class="page-error" style="display:none; padding: 20px; color: #ff6b6b; text-align: center;"></div>

                <div class="details-main-split media-row">
                    <!-- Left: Poster -->
                    <div class="hero-poster" id="person-poster">
                        <!-- Img injected here -->
                    </div>

                    <!-- Right: Info -->
                    <div class="details-info-col" id="person-info-col">
                        <h1 class="details-title" id="person-name"></h1>

                        <!-- Born / Place -->
                        <div class="details-meta-row" id="person-meta"></div>

                        <!-- Bio -->
                        <div class="details-overview">
                            <div class="overview-text ${getOverviewClampClass()}" id="person-bio" tabindex="-1"></div>
                            <button class="see-more-btn" tabindex="0" data-i18n="${shouldAlwaysShowOverviewButton() ? 'DetailedView' : 'ShowMore'}" style="display: none;">${getOverviewButtonText()}</button>
                        </div>

                        ${actions}
                    </div>
                </div>

                <!-- Center Tab Switcher Row (Below Details, Centered Above Grids) -->
                <div class="person-tab-switcher-container"${switcherId}>
                    <div class="person-tab-switcher" id="person-tab-switcher">
                        <button class="person-tab-btn focusable active" data-filter="all" tabindex="0">${i18n.t('All') || 'All'}</button>
                        <button class="person-tab-btn focusable" data-filter="movie" tabindex="0">${i18n.t('Movies') || 'Movies'}</button>
                        <button class="person-tab-btn focusable" data-filter="tv" tabindex="0">${i18n.t('TypeOptionPluralSeries') || 'Series'}</button>
                    </div>
                </div>

                <!-- Works Section -->
                <div class="person-works" id="person-works">
                    <!-- MediaGrids injected here -->
                </div>
            </div>
        </div>
    `;
}
