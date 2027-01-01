import DescriptionModal from '../../../components/DescriptionModal.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { getOverviewClampClass, getOverviewButtonText, shouldAlwaysShowOverviewButton } from '../../../utils/Utils.js';
import { updateOverviewButton } from '../shared/DetailsOverview.js';

export function showBiography(page, { describe, nextSection, html = false }) {
    const content = describe(page._person).overview || '';
    const bio = page.$('#person-bio');
    if (bio) {
        if (html) {
            bio.innerHTML = content;
            bio.querySelectorAll('a').forEach((anchor) => anchor.setAttribute('tabindex', '-1'));
        } else {
            bio.textContent = content;
        }
        bio.className = `overview-text ${getOverviewClampClass()}`;
    }
    const button = page.$('.see-more-btn');
    if (button) {
        button.style.display = 'none';
        button.textContent = getOverviewButtonText();
        button.setAttribute('data-i18n', shouldAlwaysShowOverviewButton() ? 'DetailedView' : 'ShowMore');
    }
    const column = page.$('#person-info-col');
    if (column) {
        column.style.opacity = '1';
        column.classList.add('visible');
    }
    page._biographyFrame = requestAnimationFrame(() => {
        if (page._isDestroyed) return;
        updateBiographyFocus(page, nextSection, () => {
            // An admin refresh can replace the person while the header is still rendering.
            if (!page._isDestroyed && page._person) DescriptionModal.show(describe(page._person), page);
        });
    });
}

function updateBiographyFocus(page, nextSection, openDescription) {
    const bio = page.$('#person-bio');
    const button = page.$('.see-more-btn');
    if (!bio || !button) return;
    if (!updateOverviewButton(bio, button)) {
        button.style.display = 'none';
        return;
    }
    button.style.display = 'block';
    page.registerFocusSection('person-see-more', page.$('.details-overview'), {
        orientation: 'vertical',
        leaveUp: null,
        leaveDown: nextSection,
        leaveLeft: 'sidebar'
    });
    const config = focusManager.getSectionConfig(nextSection);
    if (config) {
        config.leaveUp = 'person-see-more';
        focusManager.register(nextSection, config.container, config);
    }
    button.onclick = openDescription;
}
