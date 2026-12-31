import { renderBackdrop } from '../shared/DetailsBackdrop.js';
import { renderOverview } from '../shared/DetailsOverview.js';
import { tooltipClasses, renderTooltip } from '../shared/DetailsTooltips.js';

export function mediaLayoutClass(layout) {
    if (layout === 'posterRight') return 'layout-poster-right';
    if (layout === 'backdropMinimal') return 'layout-backdrop-minimal';
    if (layout === 'backdropLeft') return 'layout-backdrop-left';
    return 'layout-poster-left';
}

/** The rich metadata container sits outside media rows to avoid vertical snapping. */
export function renderMediaShell({ layout, tooltipMode, actions, rows, discovery = false }) {
    const classes = discovery ? 'details-page seerr-details-page' : 'details-page';
    const columnId = discovery ? ' id="details-info-col"' : '';
    return `
        <div class="page ${classes} ${mediaLayoutClass(layout)} ${tooltipClasses(tooltipMode)}">
            ${renderBackdrop('backdrop')}
            <div class="details-content page-content">
                <div class="details-main-split media-row">
                    <div class="hero-poster" id="poster"></div>
                    <div class="details-info-col"${columnId}>
                        <div class="hero-info" id="hero-info"></div>
                        <section class="details-actions" id="actions">
                            ${actions}
                            ${renderTooltip(tooltipMode)}
                        </section>
                        <div id="watch-providers-container" class="hidden"></div>
                        ${renderOverview({ id: discovery ? 'overview-text' : '' })}
                    </div>
                </div>
                <div id="rich-meta-container"${discovery ? ' class="hidden"' : ''}>
                    <div class="details-rich-meta" id="rich-meta"${discovery ? '' : ' tabindex="0"'}></div>
                </div>
                ${rows}
            </div>
        </div>
    `;
}
