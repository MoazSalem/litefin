import { getOverviewClampClass, getOverviewButtonText, shouldAlwaysShowOverviewButton } from '../../../utils/Utils.js';

/** Measure after layout. Each page controls display and the next focus section. */
export function updateOverviewButton(text, button) {
    const alwaysShow = shouldAlwaysShowOverviewButton();
    const hasText = Boolean(text.textContent && text.textContent.trim().length > 0);
    const isTruncated = text.scrollHeight > text.clientHeight + 2;
    button.textContent = getOverviewButtonText();
    button.setAttribute('data-i18n', alwaysShow ? 'DetailedView' : 'ShowMore');
    return (alwaysShow && hasText) || isTruncated;
}

export function renderOverview({ id, hidden = false } = {}) {
    const textId = id ? ` id="${id}"` : '';
    const display = hidden ? ' style="display: none;"' : '';
    return `<div class="details-overview">
                <div class="overview-text ${getOverviewClampClass()}"${textId} tabindex="-1"></div>
                <button class="see-more-btn" tabindex="0" data-i18n="${shouldAlwaysShowOverviewButton() ? 'DetailedView' : 'ShowMore'}"${display}>${getOverviewButtonText()}</button>
            </div>`;
}
