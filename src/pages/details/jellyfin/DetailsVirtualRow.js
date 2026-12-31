import { rememberCard } from '../shared/CardFocus.js';
import { mountMediaRow, mediaRowNavigation } from '../media/MediaRow.js';
import { router } from '../../../core/Router.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { scrollController } from '../../../ui/ScrollController.js';
import { logger } from '../../../utils/Logger.js';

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
        const { onFocus, onMove, onEnter } = mediaRowNavigation(virtualRow);

        list.addEventListener('focusin', onFocus);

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

                rememberCard(this, card.dataset.itemId || card.dataset.id, focusSectionName);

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
            onMove,
            onEnter,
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
