import { mountMediaRow, mediaRowNavigation } from '../media/MediaRow.js';
import { seerr } from '../../../api/seerrClient.js';
import { storage } from '../../../utils/StorageService.js';
import { i18n } from '../../../utils/i18n.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { router } from '../../../core/Router.js';
import { rememberCard } from '../shared/CardFocus.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('SeerrDetailsPage');

function renderPosterRow(page, row, items, mediaType) {
    const focusSectionName = `seerr-details-${row}`;
    page._renderVirtualRow({
        sectionId: `seerr-${row}-section`,
        listId: `seerr-${row}-row`,
        items,
        isLandscape: false,
        focusSectionName,
        renderCard: (item) => CardRenderer.createCardHtml(item, { type: 'poster' }),
        onClick: (card, item) => {
            const target =
                item || items.find((i) => String(i.Id) === String(card.getAttribute('data-id') || card.dataset.id));
            if (!target?._tmdbId) return;
            rememberCard(page, target.Id || target._tmdbId, focusSectionName);
            router.navigate(`/seerr/${target._mediaType || mediaType}/${target._tmdbId}`);
        }
    });
}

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
        const { onFocus, onMove, onEnter } = mediaRowNavigation(virtualRow, { enterAtStart: true });

        this.registerFocusSection(focusSectionName, list, {
            orientation: 'horizontal',
            leaveLeft: 'sidebar',
            enterTo: 'first',
            onMove,
            onEnter
        });

        list.addEventListener('focusin', onFocus);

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
                        rememberCard(this, target.Id, 'seerr-details-people');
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

                    renderPosterRow(this, 'collection', colData.items, mediaType);
                }
            } catch (e) {
                log.warn('Failed to load Seerr collection items', e);
            }
        }

        // Preserve sequential requests and prefer lists included with the details response.
        for (const [row, field] of [
            ['recommendations', 'Recommendations'],
            ['similar', 'Similar']
        ]) {
            let items = Array.isArray(this._item?.[field]) ? this._item[field] : [];
            if (!items.length) {
                try {
                    items = await seerr[row](mediaType, tmdbId);
                    if (this._isDestroyed) return;
                } catch (err) {
                    log.warn(`Failed to load Seerr ${row}`, err);
                }
            }
            if (items?.length) renderPosterRow(this, row, items, mediaType);
        }

        if (!this._isDestroyed) this._restoreLastFocusedItem();
    }
};
