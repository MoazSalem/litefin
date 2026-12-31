import { firstBlurHash, mountPoster } from './Poster.js';
import { api } from '../../../api/index.js';
import { router } from '../../../core/Router.js';
import { imageService } from '../../../utils/ImageService.js';
import BackdropManager from '../../../utils/BackdropManager.js';
import { customHeaders } from '../../../utils/CustomHeaders.js';
import { logger } from '../../../utils/Logger.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { storage } from '../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const DetailsImages = {
    _loadImages() {
        const item = this._item;

        // Poster
        const posterContainer = this.$('#poster');
        posterContainer.innerHTML = '';

        // Determine Aspect Ratio Type
        let posterType = 'poster';
        if (item.Type === 'Episode') posterType = 'landscape';
        if (
            item.Type === 'MusicAlbum' ||
            item.Type === 'MusicArtist' ||
            item.Type === 'Audio' ||
            item.Type === 'TvChannel'
        )
            posterType = 'square';

        // Apply class for CSS aspect ratio
        posterContainer.classList.remove('landscape', 'square', 'tv-channel-poster');
        if (posterType !== 'poster') {
            posterContainer.classList.add(posterType);
        }
        if (item.Type === 'TvChannel') {
            posterContainer.classList.add('tv-channel-poster');
        }
        posterContainer.setAttribute('data-type', item.Type || '');

        if (item.ImageTags && item.ImageTags.Primary) {
            const params = imageService.getParams('details-poster');
            const posterUrl = api.getImageUrl(item.Id, 'Primary', {
                maxWidth: params.maxWidth,
                quality: params.quality,
                tag: item.ImageTags.Primary
            });

            mountPoster(posterContainer, posterUrl, {
                name: item.Name,
                hashes: item.ImageBlurHashes?.Primary,
                fallback: () => CardRenderer.getFallbackHtml(item, posterType === 'landscape'),
                log,
                kind: 'details'
            });
        } else {
            // No primary image, show gradient fallback
            const isLandscape = posterType === 'landscape';
            posterContainer.innerHTML = CardRenderer.getFallbackHtml(item, isLandscape);
        }

        // ====================================================================
        // Backdrop Presentation & Transition Sync
        // ====================================================================
        // Resolve backdrop URL using user's configured details quality profile.
        // Store on instance so playback transitions can reuse the identical URL,
        // avoiding duplicate server re-encodes and cache misses.
        // ====================================================================
        const params = imageService.getParams('details-backdrop');
        const backdropUrl = BackdropManager.getBackdropUrl(item, {
            maxWidth: params.maxWidth,
            quality: params.quality
        });
        this._backdropUrl = backdropUrl;

        const backdropBlurHash = firstBlurHash(item.ImageBlurHashes?.Backdrop);

        if (backdropUrl) {
            BackdropManager.applyBackdrop(this.$('#backdrop'), backdropUrl, backdropBlurHash);
        } else {
            BackdropManager.clearBackdrop(this.$('#backdrop'));
        }
    },

    _loadLogo() {
        return this._loadLogoAsync();
    },

    /**
     * Load the logo image and return a promise that resolves when the logo
     * is loaded (or immediately if no logo exists).
     * @returns {Promise<void>}
     */
    _loadLogoAsync() {
        const item = this._item;
        const logoTag = item.ImageTags?.Logo || item.ParentLogoImageTag;
        const logoItemId = item.ImageTags?.Logo ? item.Id : item.ParentLogoItemId || item.SeriesId;

        if (!logoItemId || !logoTag) return Promise.resolve();

        const params = imageService.getParams('details-logo');
        let titleStyle = storage.getItem('pref:detailsTitleStyle') || 'both';
        const detailsLayout = this._getDetailsLayout(item);
        if (detailsLayout === 'backdropMinimal' || detailsLayout === 'backdropLeft') {
            titleStyle = 'logo-only';
        }
        const isLogoOnly = titleStyle === 'logo-only';
        let baseWidth = isLogoOnly ? 360 : 280;
        let baseHeight = isLogoOnly ? 140 : 100;
        if (detailsLayout === 'backdropMinimal' || detailsLayout === 'backdropLeft') {
            baseWidth = 540;
            baseHeight = 220;
        }
        const dpr = window.devicePixelRatio || 1;

        const logoUrl = api.getImageUrl(logoItemId, 'Logo', {
            fillWidth: Math.round(baseWidth * dpr),
            fillHeight: Math.round(baseHeight * dpr),
            quality: params.quality,
            tag: logoTag
        });
        const img = new Image();
        if (item.Type === 'Season' || item.Type === 'Episode') {
            const targetId = item.SeriesId;
            if (targetId) {
                img.classList.add('clickable-logo');
                img.onclick = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    log.info('Logo clicked, navigating to series details:', targetId);
                    router.navigate(`/details/${targetId}`);
                };
            }
        }

        return new Promise((resolve) => {
            // When logo image finishes loading, calculate aspect ratio and display container
            img.onload = () => {
                const logoContainer = this.$('#details-logo');
                if (logoContainer) {
                    const aspect = img.naturalWidth / img.naturalHeight || 1;
                    let maxW = isLogoOnly ? 360 : 280;
                    let minHeight = isLogoOnly ? 60 : 50;
                    let maxHeight = isLogoOnly ? 140 : 100;
                    if (detailsLayout === 'backdropMinimal' || detailsLayout === 'backdropLeft') {
                        maxW = 540;
                        minHeight = 100;
                        maxHeight = 220;
                    }
                    const targetHeight = maxW / aspect;
                    const containerHeight = Math.min(maxHeight, Math.max(minHeight, Math.round(targetHeight)));

                    // Update container dimensions to prevent layout shifts
                    logoContainer.style.height = `${containerHeight}px`;

                    // Mount logo image element into DOM
                    logoContainer.innerHTML = '';
                    logoContainer.appendChild(img);
                    img.classList.add('loaded');
                }
                resolve();
            };

            // Error recovery: fall back to JS fetch and Blob URL when native network request fails
            img.onerror = () => {
                if (customHeaders?.hasCustomHeaders?.() && !img.dataset.nativeFallbackTried) {
                    img.dataset.nativeFallbackTried = 'true';
                    customHeaders
                        .resolveImageUrl(logoUrl, null, { bypassNative: true })
                        .then((blobUrl) => {
                            if (blobUrl && blobUrl !== logoUrl) {
                                img.removeAttribute('crossorigin');
                                img.src = blobUrl;
                                return;
                            }
                            resolve();
                        })
                        .catch(() => resolve());
                } else {
                    resolve();
                }
            };

            // Resolve logo URL via CustomHeadersManager if reverse proxy authentication is required
            if (customHeaders?.hasCustomHeaders?.()) {
                const cached = customHeaders.getCachedBlobUrl(logoUrl);
                if (cached) {
                    img.src = cached;
                } else {
                    customHeaders
                        .resolveImageUrl(logoUrl)
                        .then((resolvedUrl) => {
                            img.src = resolvedUrl;
                        })
                        .catch(() => {
                            img.src = logoUrl;
                        });
                }
            } else {
                img.src = logoUrl;
            }
        });
    }
};
