import { focusManager } from '../../../ui/FocusManager.js';
import { state } from '../../../core/StateManager.js';
import { storage } from '../../../utils/StorageService.js';

export function rememberCard(page, itemId, sectionId, filter) {
    if (!itemId || storage.getItem('pref:disableFocusRestore') === 'true') return;
    const target = { itemId, sectionId };
    if (filter !== undefined) target.filter = filter;
    state.set(page._focusStateKey, target);
}

/** Consume only this route's saved card. The caller chooses the fallback focus target. */
export function restoreCardFocus(page, { snapshot, fallbackSection, virtualOnly = false, resolveRow } = {}) {
    const key = page._focusStateKey;
    if (storage.getItem('pref:disableFocusRestore') === 'true') {
        state.delete(key);
        return false;
    }
    const saved = snapshot ? snapshot() : state.get(key);
    if (!saved) return false;

    const { itemId, sectionId } = saved;
    let node;
    const row = page._virtualRows?.[sectionId];
    if (resolveRow && (row || virtualOnly)) {
        node = resolveRow(row, itemId, sectionId);
    } else {
        const section = focusManager.getSectionConfig(sectionId);
        const container = section ? section.container : page.el;
        node = container?.querySelector(`[data-item-id="${itemId}"], [data-id="${itemId}"]`);
        if (node) page.setActiveSection(section ? sectionId : fallbackSection || sectionId, false);
    }
    if (node) focusManager.focusElement(node, { instantScroll: true });
    state.delete(key);
    return !!node;
}
