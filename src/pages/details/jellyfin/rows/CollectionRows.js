import { api } from '../../../../api/index.js';
import { state } from '../../../../core/StateManager.js';
import { logger } from '../../../../utils/Logger.js';
import { storage } from '../../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const CollectionRows = {
    async _loadCollectionItems() {
        log.info('Loading collection items for:', this._itemId);

        // Determine sort order
        // Jellyfin DisplayOrder settings: Default, SortName, PremiereDate
        // User wants default for collections in Litefin to be PremiereDate (Release Date)
        let sortBy = 'PremiereDate';
        if (this._item?.DisplayOrder === 'SortName') {
            sortBy = 'SortName';
        } else if (this._item?.DisplayOrder === 'Default') {
            sortBy = 'DateModified';
        } else if (this._item?.DisplayOrder === 'PremiereDate') {
            sortBy = 'PremiereDate';
        }

        try {
            // Fetch direct child items of the collection (matching Jellyfin-web behavior)
            const response = await api.getItems({
                ParentId: this._itemId,
                Recursive: false,
                // Append rating fields when card rating badges are enabled, so collection
                // grid cards can render the on-artwork rating badge without a re-fetch.
                Fields: `ProductionYear,PrimaryImageAspectRatio${storage.getItem('pref:cardRatingsEnabled') === 'true' ? ',CommunityRating,CriticRating' : ''}`,
                SortBy: sortBy,
                SortOrder: 'Ascending',
                Limit: 300
            });

            const allItems = response.Items || [];

            // Define collection item type categories in order (matching Jellyfin-web)
            const categories = [
                {
                    key: 'movies',
                    sectionId: 'collection-movies-section',
                    listId: 'collection-movies-row',
                    filter: (item) => item.Type === 'Movie',
                    isLandscape: false,
                    cardType: 'poster'
                },
                {
                    key: 'shows',
                    sectionId: 'collection-shows-section',
                    listId: 'collection-shows-row',
                    filter: (item) => item.Type === 'Series',
                    isLandscape: false,
                    cardType: 'poster'
                },
                {
                    key: 'episodes',
                    sectionId: 'collection-episodes-section',
                    listId: 'collection-episodes-row',
                    filter: (item) => item.Type === 'Episode',
                    isLandscape: true,
                    cardType: 'thumb'
                },
                {
                    key: 'videos',
                    sectionId: 'collection-videos-section',
                    listId: 'collection-videos-row',
                    filter: (item) =>
                        item.MediaType === 'Video' &&
                        item.Type !== 'Movie' &&
                        item.Type !== 'Series' &&
                        item.Type !== 'Episode',
                    isLandscape: true,
                    cardType: 'thumb'
                },
                {
                    key: 'albums',
                    sectionId: 'collection-albums-section',
                    listId: 'collection-albums-row',
                    filter: (item) => item.Type === 'MusicAlbum',
                    isLandscape: false,
                    cardType: 'square'
                },
                {
                    key: 'books',
                    sectionId: 'collection-books-section',
                    listId: 'collection-books-row',
                    filter: (item) => item.Type === 'Book',
                    isLandscape: false,
                    cardType: 'poster'
                },
                {
                    key: 'subcollections',
                    sectionId: 'collection-subcollections-section',
                    listId: 'collection-subcollections-row',
                    filter: (item) => item.Type === 'BoxSet',
                    isLandscape: false,
                    cardType: 'poster'
                }
            ];

            let remainingItems = [...allItems];
            const activeSections = [];

            // Render categorized rows
            for (const cat of categories) {
                const categoryItems = remainingItems.filter(cat.filter);
                remainingItems = remainingItems.filter((i) => !cat.filter(i));

                if (categoryItems.length > 0) {
                    this._renderCollectionRow(
                        cat.sectionId,
                        cat.listId,
                        categoryItems,
                        null,
                        cat.isLandscape,
                        cat.cardType
                    );
                    activeSections.push(cat.sectionId);
                }
            }

            // Render leftover "Other Items" row if any exist
            if (remainingItems.length > 0) {
                this._renderCollectionRow(
                    'collection-other-section',
                    'collection-other-row',
                    remainingItems,
                    null,
                    false,
                    'poster'
                );
                activeSections.push('collection-other-section');
            }

            // Rebuild focus navigation chain across active sections
            this._rebuildNavigationChain();
        } catch (e) {
            log.warn('Failed to load collection items', e);
        }
    },

    _renderCollectionRow(sectionId, listId, items, leaveUpTarget, isLandscape = false, cardType = 'poster') {
        this._renderVirtualRow({
            sectionId: sectionId,
            listId: listId,
            items: items,
            isLandscape: isLandscape,
            cardType: cardType,
            renderCard: (item) => this._renderMediaCard(item, isLandscape, cardType),
            focusSectionName: sectionId,
            leaveUpTarget: leaveUpTarget || 'details-rich-meta'
        });
    },

    async _loadItemCollections() {
        const request = {};
        this._itemCollectionsRequest = request;
        // =========================================================================
        // Visibility & Network Request Short-Circuit
        // =========================================================================
        // Check if the user enabled "Hide Collections" in Settings -> Details Page.
        // Returning early here keeps #item-collections-section hidden and skips
        // the getItemCollections API call entirely (and any session cache lookup).
        const hideCollections = storage.getItem('pref:hideCollectionsSection') === 'true';

        if (hideCollections) {
            // Ensure the collections row stays hidden so focus navigation skips it
            // and no empty section gap appears between overview/cast and More Like This.
            const section = this.$('#item-collections-section');
            if (section) {
                section.classList.add('hidden');
            }
            return;
        }

        try {
            const cacheKey = `details:collections:${this._itemId}`;
            let collections = state.get(cacheKey);

            if (!collections) {
                const response = await api.getItemCollections(this._itemId);
                if (this._itemCollectionsRequest !== request || this._isDestroyed) return;
                collections = response.Items || [];
                if (collections.length > 0) {
                    state.set(cacheKey, collections);
                }
            }

            this._itemCollections = collections;

            if (this._itemCollections.length > 0) {
                this._renderItemCollections();
            } else {
                const section = this.$('#item-collections-section');
                if (section) {
                    section.classList.add('hidden');
                }
            }
        } catch (error) {
            if (this._itemCollectionsRequest !== request || this._isDestroyed) return;
            log.debug('Item has no collections or failed to fetch collections', error?.message || error);
            const section = this.$('#item-collections-section');
            if (section) {
                section.classList.add('hidden');
            }
        }
    },

    _renderItemCollections() {
        if (!this._itemCollections || this._itemCollections.length === 0) return;

        this._renderVirtualRow({
            sectionId: 'item-collections-section',
            listId: 'item-collections-row',
            items: this._itemCollections,
            isLandscape: false,
            renderCard: (item) => {
                return this._renderMediaCard(item, false, 'poster');
            },
            focusSectionName: 'details-item-collections',
            cardType: 'poster'
        });
    }
};
