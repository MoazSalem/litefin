import { api } from '../../../api/index.js';
import { imageService } from '../../../utils/ImageService.js';
import { log } from '../LibraryConfig.js';

export const CollectionItems = {
    async _enrichCollectionItems(items, collectionType) {
        const isPlaylist = collectionType === 'playlists';
        await Promise.all(
            items.map(async (item) => {
                try {
                    let innerItems;
                    if (isPlaylist) {
                        const resp = await api.getPlaylistItems(item.Id, {
                            Limit: 20,
                            Fields: 'ImageTags'
                        });
                        innerItems = resp?.Items || [];
                    } else {
                        const resp = await api.getItems({
                            ParentId: item.Id,
                            SortBy: 'Random',
                            Recursive: true,
                            Limit: 20,
                            Fields: 'ImageTags',
                            ImageTypeLimit: 1,
                            EnableImageTypes: 'Primary'
                        });
                        innerItems = resp?.Items || [];
                    }

                    const shuffled = innerItems.sort(() => 0.5 - Math.random());
                    const { maxWidth, quality } = imageService.getParams('card-backdrop');

                    for (const inner of shuffled) {
                        if (inner.ImageTags?.Primary) {
                            item._dynamicThumbUrl = api.getImageUrl(inner.Id, 'Primary', {
                                maxWidth,
                                quality,
                                tag: inner.ImageTags.Primary
                            });
                            break;
                        }
                    }
                } catch (e) {
                    log.warn(`Failed to fetch dynamic thumb for ${item.Name}`, e);
                }
            })
        );
    }
};
