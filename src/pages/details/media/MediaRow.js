import { focusManager } from '../../../ui/FocusManager.js';
import { VirtualCardRow } from '../../../components/VirtualCardRow.js';

/** Keep sizing, warm-up, activation and focus policies with the caller. */
export function mountMediaRow(page, { sectionId, listId, items, focusSectionName }, options, title) {
    if (page._isDestroyed) return null;
    const section = page.$(`#${sectionId}`);
    const list = page.$(`#${listId}`);
    if (!section || !list || !items || items.length === 0) return null;
    section.classList.remove('hidden');
    list.classList.add('row-items');
    if (title) {
        const titleEl = section.querySelector('.row-title');
        if (titleEl) titleEl.textContent = title;
    }
    list.innerHTML = '<div class="row-items-track"></div>';
    const trackContainer = list.querySelector('.row-items-track');
    const virtualRow = new VirtualCardRow(trackContainer, items, options);
    if (!page._virtualRows) page._virtualRows = {};
    page._virtualRows[focusSectionName] = virtualRow;
    return { list, trackContainer, virtualRow };
}

/** Sync immediately so a repeated D-pad event sees the new index before focusin bubbles. */
export function mediaRowNavigation(row, { enterAtStart = false } = {}) {
    const sync = (node) => {
        if (enterAtStart) row._hasBeenFocused = true;
        row.syncIndexFromNode(node);
    };
    return {
        onFocus(event) {
            if (event.target.classList.contains('media-card')) sync(event.target);
        },
        onMove(direction, current) {
            if (!current || current.dataset.virtualIndex === undefined) return false;
            const next = row.handleMove(direction, parseInt(current.dataset.virtualIndex, 10));
            if (!next) return false;
            sync(next);
            focusManager.focusElement(next);
            return true;
        },
        onEnter(from, options) {
            if (!from || !options || (options.direction !== 'up' && options.direction !== 'down')) return null;
            const index = enterAtStart && !row._hasBeenFocused ? 0 : row.currentIndex;
            row._updateWindow(index);
            return row.domNodes.get(index);
        }
    };
}
