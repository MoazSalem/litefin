import { mountMediaRow } from '../media/MediaRow.js';
import { seerr } from '../../../api/seerrClient.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { storage } from '../../../utils/StorageService.js';
import { i18n } from '../../../utils/i18n.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { router } from '../../../core/Router.js';
import { state } from '../../../core/StateManager.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('SeerrDetailsPage');

export const DetailsRows = {
    _renderVirtualRow(options) {
        const { items, isLandscape = false, cardType, renderCard, focusSectionName, onClick } = options;

        if (!items || !items.length) return;
        const mounted = mountMediaRow(this, options, {
            isLandscape: isLandscape,
            visibleCount: 10,
            initialWindow: Math.min(20, items.length),
            focusSectionId: focusSectionName,
            cardType: cardType,
            renderCard: renderCard
        });
        if (!mounted) return;
        const { list, trackContainer, virtualRow } = mounted;

        const handleCardClick = (e) => {
            const card = e.target.closest('.media-card');
            if (!card) return;
            const virtualIndex = parseInt(card.getAttribute('data-virtual-index') || card.dataset.virtualIndex, 10);
            let item = !isNaN(virtualIndex) ? virtualRow.items[virtualIndex] : null;
            if (!item) {
                const cardId = card.getAttribute('data-id') || card.dataset.id;
                item = virtualRow.items.find(
                    (i) => String(i.Id) === String(cardId) || String(i._tmdbId) === String(cardId)
                );
            }
            if (onClick) {
                onClick(card, item);
            } else if (item && item._tmdbId) {
                router.navigate(`/seerr/${item._mediaType || 'movie'}/${item._tmdbId}`);
            }
        };

        list.onclick = handleCardClick;
        trackContainer.onclick = handleCardClick;

        lazyLoader.observe(list);

        this.registerFocusSection(focusSectionName, list, {
            orientation: 'horizontal',
            leaveLeft: 'sidebar',
            enterTo: 'first',
            onMove: (direction, currentElement) => {
                if (!currentElement || currentElement.dataset.virtualIndex === undefined) return false;
                const currentIndex = parseInt(currentElement.dataset.virtualIndex, 10);
                const nextNode = virtualRow.handleMove(direction, currentIndex);
                if (nextNode) {
                    virtualRow._hasBeenFocused = true;
                    virtualRow.syncIndexFromNode(nextNode);
                    focusManager.focusElement(nextNode);
                    return true;
                }
                return false;
            },
            onEnter: (fromElement, options) => {
                if (fromElement && options && (options.direction === 'up' || options.direction === 'down')) {
                    const targetIndex = virtualRow._hasBeenFocused ? virtualRow.currentIndex : 0;
                    virtualRow._updateWindow(targetIndex);
                    return virtualRow.domNodes.get(targetIndex);
                }
                return null;
            }
        });

        list.addEventListener('focusin', (e) => {
            if (e.target.classList.contains('media-card')) {
                virtualRow._hasBeenFocused = true;
                virtualRow.syncIndexFromNode(e.target);
            }
        });

        this._registerFocus();
    },

    async _loadSecondaryContent(mediaType, tmdbId) {
        if (!this._item) return;

        // 1. Cast & Crew (check setting pref:hideCastSection)
        const hideCast = storage.getItem('pref:hideCastSection') === 'true';
        if (!hideCast && Array.isArray(this._item.Cast) && this._item.Cast.length > 0) {
            this._renderVirtualRow({
                sectionId: 'seerr-people-section',
                listId: 'seerr-people-row',
                items: this._item.Cast,
                isLandscape: false,
                cardType: 'person',
                renderCard: (person) => CardRenderer.createCardHtml(person, { type: 'person' }),
                focusSectionName: 'seerr-details-people',
                onClick: (card, person) => {
                    const target =
                        person ||
                        this._item.Cast.find(
                            (p) =>
                                String(p.Id) ===
                                String(card.getAttribute('data-id') || card.dataset.id || card.dataset.itemId)
                        );
                    if (target && target.Id) {
                        const stateKey = `seerr:lastFocusedItem:${this._item._tmdbId}`;
                        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                            state.set(stateKey, {
                                itemId: target.Id,
                                sectionId: 'seerr-details-people'
                            });
                        }
                        router.navigate(`/seerr/person/${target.Id}`);
                    }
                }
            });
        }

        // 1.5. Collection items (after cast row)
        const collectionObj =
            this._item?.collection ||
            (this._item?.belongsToCollection
                ? { id: this._item.belongsToCollection.id, name: this._item.belongsToCollection.name }
                : null);
        const collectionId = collectionObj?.id || (typeof collectionObj === 'number' ? collectionObj : null);
        if (collectionId) {
            try {
                const colData = await seerr.collection(collectionId);
                if (this._isDestroyed) return;
                if (colData && Array.isArray(colData.items) && colData.items.length > 0) {
                    const colTitle = colData.name || i18n.t('HeaderCollection') || 'Collection';
                    const titleEl = this.$('#seerr-collection-title');
                    if (titleEl) titleEl.textContent = colTitle;

                    this._renderVirtualRow({
                        sectionId: 'seerr-collection-section',
                        listId: 'seerr-collection-row',
                        items: colData.items,
                        isLandscape: false,
                        renderCard: (item) => CardRenderer.createCardHtml(item, { type: 'poster' }),
                        focusSectionName: 'seerr-details-collection',
                        onClick: (card, item) => {
                            const target =
                                item ||
                                colData.items.find(
                                    (i) => String(i.Id) === String(card.getAttribute('data-id') || card.dataset.id)
                                );
                            if (target && target._tmdbId) {
                                const stateKey = `seerr:lastFocusedItem:${this._item._tmdbId}`;
                                if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                                    state.set(stateKey, {
                                        itemId: target.Id || target._tmdbId,
                                        sectionId: 'seerr-details-collection'
                                    });
                                }
                                router.navigate(`/seerr/${target._mediaType || mediaType}/${target._tmdbId}`);
                            }
                        }
                    });
                }
            } catch (e) {
                log.warn('Failed to load Seerr collection items', e);
            }
        }

        // 2. Recommendations
        let recommendedItems =
            this._item && Array.isArray(this._item.Recommendations) ? this._item.Recommendations : [];
        if (!recommendedItems.length) {
            try {
                recommendedItems = await seerr.recommendations(mediaType, tmdbId);
                if (this._isDestroyed) return;
            } catch (e) {
                log.warn('Failed to load Seerr recommendations', e);
            }
        }
        if (recommendedItems && recommendedItems.length > 0) {
            this._renderVirtualRow({
                sectionId: 'seerr-recommendations-section',
                listId: 'seerr-recommendations-row',
                items: recommendedItems,
                isLandscape: false,
                renderCard: (item) => CardRenderer.createCardHtml(item, { type: 'poster' }),
                focusSectionName: 'seerr-details-recommendations',
                onClick: (card, item) => {
                    const target =
                        item ||
                        recommendedItems.find(
                            (i) => String(i.Id) === String(card.getAttribute('data-id') || card.dataset.id)
                        );
                    if (target && target._tmdbId) {
                        const stateKey = `seerr:lastFocusedItem:${this._item._tmdbId}`;
                        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                            state.set(stateKey, {
                                itemId: target.Id || target._tmdbId,
                                sectionId: 'seerr-details-recommendations'
                            });
                        }
                        router.navigate(`/seerr/${target._mediaType || mediaType}/${target._tmdbId}`);
                    }
                }
            });
        }

        // 3. Similar items
        let similarItems = this._item && Array.isArray(this._item.Similar) ? this._item.Similar : [];
        if (!similarItems.length) {
            try {
                similarItems = await seerr.similar(mediaType, tmdbId);
                if (this._isDestroyed) return;
            } catch (e) {
                log.warn('Failed to load Seerr similar items', e);
            }
        }
        if (similarItems && similarItems.length > 0) {
            this._renderVirtualRow({
                sectionId: 'seerr-similar-section',
                listId: 'seerr-similar-row',
                items: similarItems,
                isLandscape: false,
                renderCard: (item) => CardRenderer.createCardHtml(item, { type: 'poster' }),
                focusSectionName: 'seerr-details-similar',
                onClick: (card, item) => {
                    const target =
                        item ||
                        similarItems.find(
                            (i) => String(i.Id) === String(card.getAttribute('data-id') || card.dataset.id)
                        );
                    if (target && target._tmdbId) {
                        const stateKey = `seerr:lastFocusedItem:${this._item._tmdbId}`;
                        if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                            state.set(stateKey, {
                                itemId: target.Id || target._tmdbId,
                                sectionId: 'seerr-details-similar'
                            });
                        }
                        router.navigate(`/seerr/${target._mediaType || mediaType}/${target._tmdbId}`);
                    }
                }
            });
        }

        if (!this._isDestroyed) this._restoreLastFocusedItem();
    }
};
