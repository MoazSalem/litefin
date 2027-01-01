import { indexedRowMove, rowEntry } from '../../shared/VirtualRowFocus.js';

/** The caller owns the section, title escaping and insertion order. */
export function rowTrack(listId, indent = '            ') {
    return `<div class="row-items" id="${listId}">
${indent}    <div class="row-items-track"></div>
${indent}</div>`;
}

export function titledRow(title, listId) {
    return `
            <h2 class="row-title">${title}</h2>
            ${rowTrack(listId)}
        `;
}

/** Keep section boundaries and Back restoration with the page. */
export function indexedRowNavigation(virtualRow, focusManager) {
    return {
        onMove: indexedRowMove(virtualRow, focusManager),
        onEnter: rowEntry(virtualRow, { reuseMounted: true })
    };
}

/** Link rows in DOM order, including any focusable placeholders. */
export function linkBrowseRows(focusManager, prefix, keys, loadMore) {
    for (let i = 0; i < keys.length; i++) {
        const config = focusManager.getSectionConfig(prefix + keys[i]);
        if (!config) continue;
        config.leaveUp = i ? prefix + keys[i - 1] : null;
        config.leaveDown = i + 1 < keys.length ? prefix + keys[i + 1] : null;
        if (i === keys.length - 1 && loadMore) {
            config.leaveDown = () => {
                loadMore();
                return false;
            };
        }
    }
}

/** Delegate once to the stable container so recycled cards use their current row. */
export function bindBrowseCards(container, registry, { activate, focus }) {
    let lastActivation = 0;
    // Click allows scrolling and hold gestures to resolve before navigation.
    container.addEventListener('click', (event) => {
        const card = event.target.closest('.media-card');
        if (!card?.dataset.itemId) return;
        const now = Date.now();
        if (now - lastActivation < 400) return;
        lastActivation = now;
        event.stopPropagation();
        activate(card);
    });

    container.addEventListener('focusin', ({ target }) => {
        if (!target.classList.contains('media-card')) return;
        const section = target.closest('section[data-row-id]');
        if (!section) return;
        const rowId = section.getAttribute('data-row-id');
        const row = registry.get(rowId)?.virtualRow;
        if (row) row.syncIndexFromNode(target);
        focus(target, section, rowId, row);
    });
}
