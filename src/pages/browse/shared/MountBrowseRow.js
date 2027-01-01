import { VirtualCardRow } from '../../../components/VirtualCardRow.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { indexedRowNavigation } from './BrowseRow.js';

/** Register on the scroll container. Vertical links are filled in after each batch. */
export function mountBrowseRow(page, section, items, options, { restoreIndex = false } = {}) {
    const row = new VirtualCardRow(section.querySelector('.row-items-track'), items, options);
    const navigation = indexedRowNavigation(row, focusManager);
    if (restoreIndex) navigation.onRestoreIndex = (index) => row.focusByIndex(index);
    page.registerFocusSection(options.focusSectionId, section.querySelector('.row-items'), {
        orientation: 'horizontal',
        leaveUp: null,
        leaveDown: null,
        leaveLeft: 'sidebar',
        ...navigation
    });
    return row;
}
