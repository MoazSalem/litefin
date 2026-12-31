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
