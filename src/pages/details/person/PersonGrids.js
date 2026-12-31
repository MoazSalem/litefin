import MediaGrid from '../../../components/MediaGrid.js';
import { i18n } from '../../../utils/i18n.js';

export function destroyPersonGrids(page) {
    Object.values(page._grids).forEach((grid) => grid.destroy());
    page._grids = {};
}

export function mountPersonGrid(page, container, key, items, options) {
    if (!items.length) return;
    const id = options.id || `person-${key}`;
    const grid = new MediaGrid({
        type: 'poster',
        ...options,
        id,
        items,
        onClick: (card) => page._saveStateAndNavigate(`${id}-items`, card)
    });
    page._grids[key] = grid;
    grid.mount(container);
    return grid;
}

export function appearancesTitle() {
    return i18n.t('HeaderAppearances') || i18n.t('Appearances') || 'Appearances';
}

function register(page, id, element, orientation, leaveUp, leaveDown) {
    if (element) page.registerFocusSection(id, element, { orientation, leaveUp, leaveDown, leaveLeft: 'sidebar' });
}

function biographyTarget(page) {
    const button = page.$('.see-more-btn');
    return button && button.style.display !== 'none' ? 'person-see-more' : null;
}

export function registerSwitcher(page, leaveUp, leaveDown = null) {
    register(page, 'person-tab-switcher', page.$('#person-tab-switcher'), 'horizontal', leaveUp, leaveDown);
}

/** Link the visible grids in display order, inserting a button stop only when it is visible. */
export function registerPersonGrids(page, keys, { actions, switcher = true, moreButtons = false } = {}) {
    const grids = keys.map((key) => page._grids[key]).filter(Boolean);
    if (!switcher && !grids.length) return;
    const first = grids.length ? grids[0].id + '-items' : null;
    let previous = biographyTarget(page);
    if (actions) {
        actions(previous, switcher ? 'person-tab-switcher' : first);
        previous = 'person-fav-actions';
    }
    if (switcher) {
        registerSwitcher(page, previous, first);
        previous = 'person-tab-switcher';
    }
    grids.forEach(({ id }, index) => {
        const gridZone = id + '-items';
        const buttonZone = id + '-btn-zone';
        const next = grids[index + 1] ? grids[index + 1].id + '-items' : null;
        const button = moreButtons && page.$('#' + id + '-btn');
        const visible = button && button.offsetParent !== null;
        register(page, gridZone, page.$('#' + gridZone), 'grid', previous, visible ? buttonZone : next);
        if (visible) register(page, buttonZone, button.parentElement, 'horizontal', gridZone, next);
        previous = visible ? buttonZone : gridZone;
    });
}
