import { getOverviewClampClass, getOverviewButtonText, shouldAlwaysShowOverviewButton } from '../../../utils/Utils.js';

export function mediaLayoutClass(layout) {
    if (layout === 'posterRight') return 'layout-poster-right';
    if (layout === 'backdropMinimal') return 'layout-backdrop-minimal';
    if (layout === 'backdropLeft') return 'layout-backdrop-left';
    return 'layout-poster-left';
}

/** Both layouts share the hero. Only the discovery page needs named info and overview nodes. */
export function renderMediaHero({ actions, tooltipMode, namedNodes = false }) {
    const columnId = namedNodes ? ' id="details-info-col"' : '';
    const overviewId = namedNodes ? ' id="overview-text"' : '';
    return `<div class="details-main-split media-row">
                        <div class="hero-poster" id="poster"></div>
                        <div class="details-info-col"${columnId}>
                            <div class="hero-info" id="hero-info"></div>
                            <section class="details-actions" id="actions">
                                ${actions}
                                <div class="action-btn-tooltip-bar style-${tooltipMode}" id="action-tooltip-bar">
                                    <span class="action-btn-tooltip-text" id="action-tooltip-text"></span>
                                </div>
                            </section>
                            <div id="watch-providers-container" class="hidden"></div>
                            <div class="details-overview">
                                <div class="overview-text ${getOverviewClampClass()}"${overviewId} tabindex="-1"></div>
                                <button class="see-more-btn" tabindex="0" data-i18n="${shouldAlwaysShowOverviewButton() ? 'DetailedView' : 'ShowMore'}">${getOverviewButtonText()}</button>
                            </div>
                        </div>
                    </div>`;
}
