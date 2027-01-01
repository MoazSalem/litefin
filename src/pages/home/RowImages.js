import { api } from '../../api/index.js';
import { lazyLoader } from '../../utils/LazyLoader.js';
import { i18n } from '../../utils/i18n.js';
import { imageCache } from '../../utils/ImageCache.js';
import { imageService } from '../../utils/ImageService.js';

/**
 * Maximum number of images to preload per row.
 * Keeps memory usage bounded to roughly one screen-worth.
 */
const IMAGE_PREWARM_PER_ROW = 10;

export const RowImages = {
    /**
     * Pre-warms the image cache for the first N items in a row.
     * Fires asynchronously in the background without blocking rendering.
     *
     * @param {RowDescriptor} descriptor
     * @param {Array} items
     */
    _preWarmImagesForRow(descriptor, items) {
        if (!items || items.length === 0) return;

        const isLandscape = descriptor.layout === 'landscape';
        let sizeType;
        if (descriptor.layout === 'landscape') {
            sizeType = 'card-backdrop';
        } else if (descriptor.layout === 'square') {
            sizeType = 'square';
        } else {
            sizeType = 'poster';
        }
        const { maxWidth, maxHeight, quality } = imageService.getParams(sizeType, descriptor.contextType);

        // VirtualCardRow already eagerly initiates loads for the first visibleCount cards.
        // To avoid duplicate network requests and connection pool starvation on Tizen,
        // pre-warm only the items beyond the visible window (horizontal scroll lookahead).
        const rowItemsEl = document.getElementById(`row-items-${descriptor.id}`);
        const rowWidth = rowItemsEl ? rowItemsEl.clientWidth : 0;
        const { visibleCount } = this._computeRowSizing(isLandscape, descriptor.cardType || 'poster', rowWidth);
        const subset = items.slice(visibleCount, visibleCount + IMAGE_PREWARM_PER_ROW);
        if (subset.length === 0) return;

        const urls = [];

        for (const item of subset) {
            const itemId = item.Id;
            let url = null;

            if (isLandscape) {
                // Landscape priority: Thumb → Backdrop → SeriesThumb → Primary
                if (item.ImageTags?.Thumb) {
                    url = api.getImageUrl(itemId, 'Thumb', { maxWidth, maxHeight, quality, tag: item.ImageTags.Thumb });
                } else if (item.BackdropImageTags?.length > 0) {
                    url = api.getImageUrl(itemId, 'Backdrop', { maxWidth, maxHeight, quality });
                } else if (item.SeriesId && item.SeriesThumbImageTag) {
                    url = api.getImageUrl(item.SeriesId, 'Thumb', {
                        maxWidth,
                        maxHeight,
                        quality,
                        tag: item.SeriesThumbImageTag
                    });
                } else if (item.ImageTags?.Primary) {
                    url = api.getImageUrl(itemId, 'Primary', {
                        maxWidth,
                        maxHeight,
                        quality,
                        tag: item.ImageTags.Primary
                    });
                } else if (item.SeriesId) {
                    // Fallback to parent series primary poster if no episode or landscape thumbnail exists
                    url = api.getImageUrl(item.SeriesId, 'Primary', {
                        maxWidth,
                        maxHeight,
                        quality,
                        ...(item.SeriesPrimaryImageTag ? { tag: item.SeriesPrimaryImageTag } : {})
                    });
                }
            } else {
                // Portrait priority: Item Primary → Series Primary
                if (item.ImageTags?.Primary) {
                    url = api.getImageUrl(itemId, 'Primary', {
                        maxWidth,
                        maxHeight,
                        quality,
                        tag: item.ImageTags.Primary
                    });
                } else if (item.SeriesId) {
                    url = api.getImageUrl(item.SeriesId, 'Primary', { maxWidth, maxHeight, quality });
                }
            }

            if (url) urls.push(url);
        }

        if (urls.length > 0) {
            // Non-blocking background preload
            imageCache.preload(urls);
        }
    },

    /**
     * Updates the rendered library card's image to reflect the dynamic thumb URL,
     * and adds the overlay label if missing. The overlay is normally baked into the
     * card HTML at render time only when _dynamicThumbUrl was already set — since
     * enrichment runs after render, we inject it here.
     * @param {string} libId - Library ID
     * @param {string} url - New dynamic thumbnail URL
     * @param {string} [name] - Library display name (for overlay label)
     */
    _applyDynamicThumbToCard(libId, url, name) {
        const lazyImg = document.querySelector(`.media-card[data-item-id="${libId}"] .lazy`);
        if (!lazyImg) return;
        if (lazyImg.dataset.src === url) return;

        lazyImg.dataset.src = url;

        if (!lazyImg.classList.contains('loaded') && !lazyImg.hasAttribute('data-lazy-loading')) {
            lazyLoader.forceLoad(lazyImg);
        } else if (lazyImg.classList.contains('loaded')) {
            lazyImg.src = url;
        }

        // Insert overlay label when a dynamic thumbnail is applied and remove outside label
        const imageDiv = lazyImg.closest('.card-image');
        if (imageDiv && name && !imageDiv.querySelector('.card-overlay-label')) {
            imageDiv.insertAdjacentHTML(
                'afterbegin',
                `<div class="card-overlay-tint"></div><div class="card-overlay-label">${i18n.ensureBiDi(name)}</div>`
            );
            const card = lazyImg.closest('.media-card');
            const outsideInfo = card?.querySelector('.card-info:not(.inside)');
            if (outsideInfo) {
                outsideInfo.remove();
            }
        }
    }
};
