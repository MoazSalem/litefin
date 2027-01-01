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
        // Handle horizontal navigation within the virtual row
        onMove: (direction, currentElement) => {
            if (!currentElement || currentElement.dataset.virtualIndex === undefined) {
                return false; // Let spatial nav take over
            }
            const idx = parseInt(currentElement.dataset.virtualIndex, 10);
            const nextNode = virtualRow.handleMove(direction, idx);
            if (nextNode) {
                focusManager.focusElement(nextNode);
                return true;
            }
            return false;
        },

        // Restore last-focused position in this row when entering from another row
        onEnter: (fromElement, options) => {
            if (fromElement && options && (options.direction === 'up' || options.direction === 'down')) {
                // Return the remembered card index, mounting it if needed
                const existingNode = virtualRow.domNodes.get(virtualRow.currentIndex);
                if (existingNode && existingNode.isConnected) {
                    return existingNode;
                }
                // Node was evicted (user had scrolled far); remount and return it
                virtualRow._updateWindow(virtualRow.currentIndex);
                return virtualRow.domNodes.get(virtualRow.currentIndex);
            }
            return null;
        }
    };
}
