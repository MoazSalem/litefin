import { mediaRowSizing } from '../../shared/MediaRowSizing.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { VirtualCardRow } from '../../../components/VirtualCardRow.js';

export const LibraryVirtualRow = {
    _mountLibraryVirtualRow(section, row, rowIndex, displayItems, renderCard) {
        const trackContainer = section.querySelector('.row-items-track');
        const virtualRow = new VirtualCardRow(trackContainer, displayItems, {
            isLandscape: row.isLandscape || false,
            cardType: row.cardType || 'poster',
            ...mediaRowSizing(row.isLandscape, displayItems.length),
            focusSectionId: `library-row-${rowIndex}`,
            renderCard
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
