import { focusManager } from '../../../ui/FocusManager.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { VirtualCardRow } from '../../../components/VirtualCardRow.js';

export const LibraryVirtualRow = {
    _mountLibraryVirtualRow(section, row, rowIndex, displayItems) {
        const trackContainer = section.querySelector('.row-items-track');
        const virtualRow = new VirtualCardRow(trackContainer, displayItems, {
            isLandscape: row.isLandscape || false,
            cardType: row.cardType || 'poster',
            visibleCount: row.isLandscape ? 8 : 12,
            // Eagerly render the first several cards so the row is navigable
            // immediately when focused rather than building nodes on first keypress.
            // 5 for landscape (wider cards), 7 for portrait.
            initialWindow: row.isLandscape ? 5 : Math.min(7, displayItems.length),
            focusSectionId: `library-row-${rowIndex}`,
            renderCard: (item) =>
                CardRenderer.createCardHtml(item, {
                    isLandscape: row.isLandscape || false,
                    type: row.cardType || 'poster',
                    contextType: row.contextType || null
                })
        });

        if (!this._virtualRows) this._virtualRows = [];
        this._virtualRows[rowIndex] = virtualRow;

        // Track focus sync for the instance
        section.addEventListener('focusin', (e) => {
            if (e.target.classList.contains('media-card') && virtualRow) {
                virtualRow.syncIndexFromNode(e.target);
            }
        });
        return virtualRow;
    },

    _moveInLibraryRow(virtualRow, direction) {
        const nextNode = virtualRow.handleMove(direction);
        if (nextNode) {
            focusManager.focusElement(nextNode);
            return true;
        }
        return false;
    }
};
