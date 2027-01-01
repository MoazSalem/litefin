import { focusManager } from '../../ui/FocusManager.js';
import CardRenderer from '../../utils/CardRenderer.js';
import { log } from './HomeConfig.js';

/**
 * Whether two row item lists would render the same cards (ids, order, user data,
 * and displayed metadata/image tags).
 * @param {Array} a
 * @param {Array} b
 * @returns {boolean}
 */
function sameRowItems(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i] || {};
        const y = b[i] || {};
        if (x.Id !== y.Id) return false;
        // Compare visible metadata & primary/backdrop artwork tags so refreshes
        // and image replacements are never skipped as "unchanged".
        if (x.Name !== y.Name || x.ProductionYear !== y.ProductionYear) return false;
        const ix = x.ImageTags || {};
        const iy = y.ImageTags || {};
        if (ix.Primary !== iy.Primary || ix.Thumb !== iy.Thumb) return false;
        const bx = x.BackdropImageTags && x.BackdropImageTags[0];
        const by = y.BackdropImageTags && y.BackdropImageTags[0];
        if (bx !== by || x.ParentThumbImageTag !== y.ParentThumbImageTag || x.ParentPrimaryImageTag !== y.ParentPrimaryImageTag) {
            return false;
        }
        const ux = x.UserData || {};
        const uy = y.UserData || {};
        if (
            ux.PlaybackPositionTicks !== uy.PlaybackPositionTicks ||
            ux.Played !== uy.Played ||
            ux.IsFavorite !== uy.IsFavorite ||
            ux.UnplayedItemCount !== uy.UnplayedItemCount
        ) {
            return false;
        }
    }
    return true;
}

export const RowRefresh = {
    _queueRowRefresh(refresh) {
        const next = (this._rowRefresh || Promise.resolve()).then(() => {
            if (this._isMounted && !this._suspended) return refresh();
        });
        this._rowRefresh = next.catch(() => {});
        return next;
    },

    /**
     * Apply targeted item changes from the dialog or collected while Home was suspended:
     * - UserData updates patch card DOM badges in place with zero extra fetches
     *   for normal rows, and re-fetch only server-filtered rows (resume, next-up,
     *   latest when hidePlayedInLatest is active, or parent series rows).
     * - Metadata/image updates re-fetch only rows (and hero) containing the
     *   changed item IDs.
     * @private
     */
    async _applyPendingItemChanges(userDataChanges, metadataIds, metadataAll, imagesChanged) {
        return this._queueRowRefresh(async () => {
            const rowsToRefetch = new Set();
            const forceReplaceIds = new Set();
            let refreshHero = false;

            // Clear cached card HTML so virtual row window recycles render fresh badges/images
            CardRenderer.clearCache();

            // ── 1. UserData changes: patch cards in place, queue filtered rows ──
            if (userDataChanges && userDataChanges.size > 0) {
                let anyPlayedChanged = false;
                const changedSeriesIds = new Set();
                for (const change of userDataChanges.values()) {
                    if (change.userData && change.userData.Played !== undefined) {
                        anyPlayedChanged = true;
                        if (change.seriesId) changedSeriesIds.add(change.seriesId);
                    }
                }

                // Server-filtered rows depend on Played/PlaybackPositionTicks for membership
                if (this._rowRegistry.has('resume')) rowsToRefetch.add('resume');
                if (this._rowRegistry.has('next-up')) rowsToRefetch.add('next-up');

                const hidePlayedInLatest = this._shouldHidePlayedInLatest();
                for (const [id, entry] of this._rowRegistry) {
                    const items = entry.virtualRow && entry.virtualRow.items;
                    if (!items || !items.length) continue;

                    // Re-fetch Latest rows only when hiding played items and played state changed
                    if (hidePlayedInLatest && anyPlayedChanged && id.startsWith('latest-')) {
                        rowsToRefetch.add(id);
                    }

                    for (let i = 0; i < items.length; i++) {
                        const item = items[i];
                        if (!item) continue;

                        // Direct match: patch item UserData and its live DOM card in place
                        const change = userDataChanges.get(item.Id);
                        if (change) {
                            item.UserData = { ...(item.UserData || {}), ...change.userData };
                            const cards = entry.sectionEl
                                ? entry.sectionEl.querySelectorAll(`.media-card[data-item-id="${item.Id}"]`)
                                : [];
                            for (let c = 0; c < cards.length; c++) {
                                CardRenderer.patchCardUserData(cards[c], item);
                            }
                        }

                        // Episode played change affects its parent Series card's unplayed badge count
                        if (changedSeriesIds.has(item.Id)) {
                            rowsToRefetch.add(id);
                        }
                    }
                }
            }

            // ── 2. Metadata / image changes: queue only matching rows & hero ────
            if (metadataAll) {
                for (const id of this._rowRegistry.keys()) {
                    rowsToRefetch.add(id);
                    forceReplaceIds.add(id);
                }
                refreshHero = true;
            } else if (metadataIds && metadataIds.size > 0) {
                for (const [id, entry] of this._rowRegistry) {
                    const items = entry.virtualRow && entry.virtualRow.items;
                    if (!items || !items.length) continue;
                    const hasMatch = items.some(
                        (item) =>
                            item &&
                            (metadataIds.has(item.Id) ||
                                (item.SeriesId && metadataIds.has(item.SeriesId)) ||
                                (item.SeasonId && metadataIds.has(item.SeasonId)))
                    );
                    if (hasMatch) {
                        rowsToRefetch.add(id);
                        // Force replace on explicit metadata/image refreshes so even
                        // same-tag overwrites pick up the new cached image.
                        forceReplaceIds.add(id);
                    }
                }

                // Refresh hero carousel only if a changed item is currently featured in it
                if (this._hero && Array.isArray(this._hero._items)) {
                    refreshHero = this._hero._items.some(
                        (item) =>
                            item &&
                            (metadataIds.has(item.Id) ||
                                (item.SeriesId && metadataIds.has(item.SeriesId)))
                    );
                }
            }

            // ── 3. Re-fetch only the queued rows ────────────────────────────────
            if (rowsToRefetch.size > 0) {
                const descriptors = this._getRowDescriptors();
                const byId = new Map(descriptors.map((d) => [d.id, d]));
                for (const id of rowsToRefetch) {
                    const desc = byId.get(id);
                    const entry = this._rowRegistry.get(id);
                    if (!desc || !entry) continue;
                    let items;
                    try {
                        items = await desc.fetchFn();
                    } catch (err) {
                        log.warn(`Targeted refresh of row "${id}" failed`, err);
                        continue;
                    }
                    if (!this._isMounted || this._suspended) return;
                    const current = this._rowRegistry.get(id);
                    if (!current) continue;
                    const nextItems = items || [];
                    if (!forceReplaceIds.has(id) && !imagesChanged && sameRowItems(current.virtualRow.items, nextItems)) {
                        continue;
                    }
                    this._replaceRow(desc, current, nextItems);
                }
            }

            // ── 4. Refresh hero carousel if its featured items were mutated ─────
            if (refreshHero && this._isMounted && !this._suspended) {
                try {
                    await this._loadHeroCarousel();
                } catch (err) {
                    log.warn('Targeted hero carousel refresh failed', err);
                }
            }

            this._savePageCache();
        });
    },

    /**
     * Re-fetch the rendered rows and re-render only the rows whose content changed
     * (items, order, progress, played/favourite state). Used when a kept Home comes
     * back after playback or after changes made elsewhere: the page appears at once
     * with its focus and scroll, and changed rows update in place a moment later.
     * @private
     */
    async _softRefreshRows() {
        return this._queueRowRefresh(async () => {
            const descriptors = this._getRowDescriptors();
            const byId = new Map(descriptors.map((d) => [d.id, d]));
            const rowIds = Array.from(this._rowRegistry.keys());
            for (const id of rowIds) {
                const desc = byId.get(id);
                const entry = this._rowRegistry.get(id);
                if (!desc || !entry) continue;
                let items;
                try {
                    items = await desc.fetchFn();
                } catch (err) {
                    log.warn(`Refresh of row "${id}" failed`, err);
                    continue;
                }
                if (!this._isMounted || this._suspended) return;
                const current = this._rowRegistry.get(id);
                if (!current || sameRowItems(current.virtualRow.items, items || [])) continue;
                this._replaceRow(desc, current, items || []);
            }
            this._savePageCache();
        });
    },

    /**
     * Swap a rendered row's content, keeping focus on the same item (or the nearest
     * card when that item left the row). An empty result removes the row.
     * @private
     */
    _replaceRow(desc, entry, items) {
        const sectionName = `home-row-${desc.id}`;
        const focused = focusManager.getFocused();
        const hadFocus = !!(focused && entry.sectionEl.contains(focused));
        const focusedId = hadFocus ? focused.dataset.itemId : null;
        const focusedIdx = hadFocus ? parseInt(focused.dataset.virtualIndex, 10) || 0 : -1;
        const container = this.$('#home-rows');

        this._rowRegistry.delete(desc.id);
        this._virtualRows = this._virtualRows.filter((v) => v !== entry.virtualRow);

        if (!items.length) {
            const prev = entry.sectionEl.previousElementSibling;
            const next = entry.sectionEl.nextElementSibling;
            focusManager.unregister(sectionName);
            entry.sectionEl.remove();
            for (const neighbour of [prev, next]) {
                if (neighbour && neighbour.dataset && neighbour.dataset.rowId && container) {
                    this._relinkAdjacentSections(container, neighbour, neighbour.dataset.rowId);
                }
            }
            if (hadFocus) {
                const target =
                    (next && next.dataset && next.dataset.rowId) || (prev && prev.dataset && prev.dataset.rowId);
                if (target) focusManager.setActiveSection(`home-row-${target}`, true);
            }
            return;
        }

        this._renderRow(desc, items);
        const fresh = this._rowRegistry.get(desc.id);
        if (hadFocus && fresh) {
            let idx = focusedId ? items.findIndex((it) => it && it.Id === focusedId) : -1;
            if (idx < 0) idx = Math.max(0, Math.min(focusedIdx, items.length - 1));
            const node = fresh.virtualRow.focusByIndex(idx);
            if (node) focusManager.focusElement(node, { instantScroll: true });
        }
    }
};
