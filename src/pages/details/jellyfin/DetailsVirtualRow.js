import { mountMediaRow } from '../media/MediaRow.js';
import { router } from '../../../core/Router.js';
import { state } from '../../../core/StateManager.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { logger } from '../../../utils/Logger.js';
import { storage } from '../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const DetailsVirtualRow = {
    _renderVirtualRow(options) {
        const {
            items,
            isLandscape,
            renderCard,
            leaveUpTarget,
            focusSectionName,
            titleElText,
            cardType,
            onClick,
            currentIndex
        } = options;

        if (!items || !items.length) return;
        const mounted = mountMediaRow(
            this,
            options,
            {
                isLandscape: isLandscape,
                visibleCount: isLandscape ? 8 : 12,
                // For portrait rows, eagerly render up to 7 cards on initial load to prevent
                // the blank-then-pop effect when the user first navigates down to the row.
                // We cap portrait at 7 instead of items.length to keep construction time low.
                initialWindow: isLandscape ? 5 : Math.min(7, items.length),
                focusSectionId: focusSectionName,
                cardType: cardType,
                renderCard: renderCard,
                currentIndex: currentIndex
            },
            titleElText
        );
        if (!mounted) return;
        const { list, virtualRow } = mounted;
        this._warmVirtualRow(virtualRow);

        lazyLoader.observe(list);

        list.addEventListener('focusin', (e) => {
            if (e.target.classList.contains('media-card')) {
                virtualRow.syncIndexFromNode(e.target);
            }
        });

        list.onclick = (e) => {
            const card = e.target.closest('.media-card');
            if (card) {
                // -------------------------------------------------------------
                // Block navigation events if the clicked card is unpressable
                // (e.g. the active current episode card in siblings row).
                // -------------------------------------------------------------
                if (card.classList.contains('unpressable')) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }

                // Save clicked item for exact focus restoration, scoped by current page item ID
                // to prevent child DetailsPages from consuming parent state
                const stateKey = `details:lastFocusedItem:${this._itemId}`;
                if (card.dataset.itemId) {
                    if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                        state.set(stateKey, {
                            itemId: card.dataset.itemId,
                            sectionId: focusSectionName
                        });
                    }
                } else if (card.dataset.id) {
                    // Fallback for some cards that might use data-id
                    if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                        state.set(stateKey, {
                            itemId: card.dataset.id,
                            sectionId: focusSectionName
                        });
                    }
                }

                if (onClick) {
                    onClick(card);
                } else if (card.dataset.itemId) {
                    // Special handling for Persons and Artists: navigate to the unified PersonPage
                    const itemType = card.dataset.type;
                    if (
                        itemType === 'Person' ||
                        itemType === 'MusicArtist' ||
                        itemType === 'Artist' ||
                        itemType === 'AlbumArtist'
                    ) {
                        log.info('Navigating to PersonPage:', card.dataset.itemId);
                        router.navigate(`/person/${card.dataset.itemId}`);
                    } else {
                        log.info('Navigating to item details:', card.dataset.itemId);
                        router.navigate(`/details/${card.dataset.itemId}`);
                    }
                }
            }
        };

        const upwardLink =
            leaveUpTarget || this._getPreviousVisibleSection(focusSectionName)?.targetName || 'details-actions';
        const nextSection = this._getNextVisibleSection(focusSectionName);
        const leaveDownTarget = nextSection ? nextSection.targetName : null;

        this.registerFocusSection(focusSectionName, list, {
            orientation: 'horizontal',
            leaveUp: upwardLink,
            leaveDown: leaveDownTarget,
            leaveLeft: 'sidebar',
            onMove: (direction, currentElement) => {
                if (!currentElement || currentElement.dataset.virtualIndex === undefined) {
                    return false;
                }

                const currentIndex = parseInt(currentElement.dataset.virtualIndex, 10);
                const nextNode = virtualRow.handleMove(direction, currentIndex);

                if (nextNode) {
                    // Manually sync the index immediately to prevent race conditions on rapid key presses.
                    // This ensures the next 'handleMove' call uses the correct 'currentIndex' before focusin bubbles.
                    virtualRow.syncIndexFromNode(nextNode);

                    focusManager.focusElement(nextNode);
                    return true;
                }
                return false;
            },
            onEnter: (fromElement, options) => {
                // Only intercept for vertical entry.
                // Instead of spatial X alignment, we restore the row's last focused index.
                // This prevents rows from shifting and acting like grids.
                if (fromElement && options && (options.direction === 'up' || options.direction === 'down')) {
                    virtualRow._updateWindow(virtualRow.currentIndex);
                    return virtualRow.domNodes.get(virtualRow.currentIndex);
                }
                return null;
            },
            onRestoreIndex: (index) => {
                return virtualRow.focusByIndex(index);
            }
        });

        this._updateLeaveDown(upwardLink, focusSectionName);
    },

    /**
     * Builds a virtual row's full card window while nothing scrolls, instead of on the
     * first press into the row: building it there made that key press take 35-55 ms on
     * a Samsung Tizen 9 TV (one or two extra repeated frames per first visit to a row).
     * One row per idle moment; rows that were removed in the meantime are skipped.
     * @param {VirtualCardRow} virtualRow
     * @private
     */
    _warmVirtualRow(virtualRow) {
        if (!this._rowWarmQueue) this._rowWarmQueue = [];
        this._rowWarmQueue.push(virtualRow);
        if (this._cancelRowWarm) return;
        const warmNext = () => {
            this._cancelRowWarm = null;
            const row = this._rowWarmQueue && this._rowWarmQueue.shift();
            if (!row) return;
            if (row.track && row.track.isConnected) row._updateWindow(row.currentIndex);
            if (this._rowWarmQueue && this._rowWarmQueue.length > 0)
                this._cancelRowWarm = scrollController.whenIdle(warmNext);
        };
        this._cancelRowWarm = scrollController.whenIdle(warmNext);
    }
};
