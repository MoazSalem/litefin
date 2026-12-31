import { api } from '../../../api/index.js';
import { router } from '../../../core/Router.js';
import { imageService } from '../../../utils/ImageService.js';
import { platformInfo } from '../../../utils/PlatformInfo.js';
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

            // Resolve Poster BlurHash (defaults to disabled on c26 / ancient Chrome)
            const blurhashPref = storage.getItem('litefin:disableBlurhash');
            const isBlurHashDisabled = blurhashPref !== null ? blurhashPref === 'true' : platformInfo.isAncientChrome;
            let posterBlurHash = '';
            if (!isBlurHashDisabled && item.ImageBlurHashes?.Primary) {
                const keys = Object.keys(item.ImageBlurHashes.Primary);
                if (keys.length > 0) {
                    posterBlurHash = item.ImageBlurHashes.Primary[keys[0]];
                }
            }

            // Render dynamic BlurHash canvas placeholder
            let posterCanvas = null;
            if (posterBlurHash) {
                posterCanvas = document.createElement('canvas');
                posterCanvas.className = 'blurhash-canvas poster-blurhash';
                posterCanvas.style.position = 'absolute';
                posterCanvas.style.top = '0';
                posterCanvas.style.left = '0';
                posterCanvas.style.width = '100%';

                posterContainer.appendChild(posterCanvas);

                // Decode at a lightweight size asynchronously
                import('../../../utils/BlurHashDecoder.js')
                    .then(({ default: BlurHashDecoder }) => {
                        const pixels = BlurHashDecoder.decode(posterBlurHash, 32, 48);
                        if (pixels && posterCanvas) {
                            posterCanvas.width = 32;
                            posterCanvas.height = 48;
                            const ctx = posterCanvas.getContext('2d');
                            const imageData = ctx.createImageData(32, 48);
                            imageData.data.set(pixels);
                            ctx.putImageData(imageData, 0, 0);
                        }
                    })
                    .catch((err) => log.error('Failed to decode poster blurhash', err));
            }

            /*
             * ================================================================
             * Primary Poster Artwork Presentation
             * ================================================================
             * Instantiates the primary poster image element. When custom headers
             * are active (e.g. Cloudflare Access), resolves via CustomHeadersManager
             * to fetch the authenticated blob URL so native WebViews display it.
             * ================================================================
             */
            const showFallback = () => {
                // Ensure BlurHash placeholder canvas is removed when falling back
                if (posterCanvas && posterCanvas.parentNode) {
                    posterCanvas.parentNode.removeChild(posterCanvas);
                }
                const isLandscape = posterType === 'landscape';
                posterContainer.innerHTML = CardRenderer.getFallbackHtml(item, isLandscape);
            };

            const applyPoster = (effectivePosterUrl) => {
                const img = new Image();
                img.onload = () => {
                    img.classList.add('loaded');
                    // Fade out and remove canvas when image loads
                    if (posterCanvas) {
                        posterCanvas.style.opacity = '0';
                        setTimeout(() => {
                            if (posterCanvas && posterCanvas.parentNode) {
                                posterCanvas.parentNode.removeChild(posterCanvas);
                            }
                        }, 250);
                    }
                };
                img.onerror = () => {
                    log.warn(`Failed to load details poster from ${effectivePosterUrl}`);
                    // If native interception was used and the direct request failed, fallback to JS fetch & blob
                    if (customHeaders?.hasCustomHeaders?.() && effectivePosterUrl === posterUrl) {
                        customHeaders
                            .resolveImageUrl(posterUrl, null, { bypassNative: true })
                            .then((blobUrl) => {
                                if (blobUrl && blobUrl !== posterUrl) {
                                    img.src = blobUrl;
                                    return;
                                }
                                showFallback();
                            })
                            .catch(() => showFallback());
                        return;
                    }
                    showFallback();
                };
                img.src = effectivePosterUrl;
                img.alt = item.Name;
                posterContainer.appendChild(img);
            };

            // Check if reverse proxy headers are active for the Jellyfin server
            if (customHeaders?.hasCustomHeaders?.()) {
                const cached = customHeaders.getCachedBlobUrl(posterUrl);
                if (cached) {
                    applyPoster(cached);
                } else {
                    customHeaders
                        .resolveImageUrl(posterUrl)
                        .then((resolvedUrl) => applyPoster(resolvedUrl))
                        .catch(() => applyPoster(posterUrl));
                }
            } else {
                applyPoster(posterUrl);
            }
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

        // Resolve Backdrop BlurHash
        let backdropBlurHash = '';
        if (item.ImageBlurHashes?.Backdrop) {
            const keys = Object.keys(item.ImageBlurHashes.Backdrop);
            if (keys.length > 0) {
                backdropBlurHash = item.ImageBlurHashes.Backdrop[keys[0]];
            }
        }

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
