/** A repeated D-pad move must start at the physical card, even if focusin is still queued. */
export function indexedRowMove(row, focusManager, beforeFocus) {
    return (direction, current) => {
        if (!current || current.dataset.virtualIndex === undefined) return false;
        const next = row.handleMove(direction, parseInt(current.dataset.virtualIndex, 10));
        if (!next) return false;
        if (beforeFocus) beforeFocus(next);
        focusManager.focusElement(next);
        return true;
    };
}

/** Only vertical entry restores a card. Horizontal entry stays with spatial navigation. */
export function rowEntry(row, { reuseMounted = false, enterAtStart = false } = {}) {
    return (from, options) => {
        if (!from || (options?.direction !== 'up' && options?.direction !== 'down')) return null;
        const index = enterAtStart && !row._hasBeenFocused ? 0 : row.currentIndex;
        if (reuseMounted) {
            const node = row.domNodes.get(index);
            if (node?.isConnected) return node;
        }
        row._updateWindow(index);
        return row.domNodes.get(index);
    };
}
