import { bindMediaActions } from '../../../ui/MediaCardActions.js';
import { router } from '../../../core/Router.js';

export function initPerson(page, log) {
    bindMediaActions(page, { groups: () => Object.values(page._grids).map((grid) => grid.items) });
    page._personId = page.params.id;
    if (!page._personId) {
        log.error('No person ID provided');
        router.back();
        return;
    }
    try {
        page._setupFocus();
        page._setupTooltipListener?.();
        page._loadPersonDetails();
    } catch (err) {
        log.error('Person initialization failed', err);
        page.showError('Critical Error: ' + err.message);
    }
}

export function stopPerson(page) {
    page._isDestroyed = true;
    if (page._biographyFrame != null) cancelAnimationFrame(page._biographyFrame);
    page._biographyFrame = null;
}
