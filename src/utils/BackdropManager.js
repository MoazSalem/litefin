/**
 * ============================================================================
 * Litefin Tizen - Backdrop Manager
 * ============================================================================
 * Centralized utility for handling backdrop images.
 * Manages fetching URLs, smart selection (e.g. for persons), and preloading.
 * ============================================================================
 */

import { api } from '../api/index.js';
import { imageService } from './ImageService.js';

import { storage } from './StorageService.js';
import { platformInfo } from './PlatformInfo.js';
import { customHeaders } from './CustomHeaders.js';
import { logger } from './Logger.js';

const log = logger.create('BackdropManager');

class BackdropManager {
    /**
     * Get the backdrop URL for an item.
     * Handles fallback to parent backdrop if the item itself has none.
     * @param {Object} item - The media item
     * @param {Object} options - Options for image URL generation (maxWidth, etc.)
     * @returns {string|null} The backdrop URL or null if none found
     */
    static getBackdropUrl(item, options = null) {
        if (!item) return null;

        // ====================================================================
        // Image Optimization Options Resolution
        // ====================================================================
        // Resolve default dimensions and compression quality from ImageService.
        // If the caller provides partial options (such as only maxWidth), ensure
        // missing attributes (like quality) are safely backfilled from the active
        // quality preset rather than omitting them and causing server re-encode issues.
        // ====================================================================
        if (!options) {
            const params = imageService.getParams('backdrop');
            options = { maxWidth: params.maxWidth, quality: params.quality };
        } else {
            // Clone options object so we do not mutate the caller's parameter
            options = { ...options };
            const params = imageService.getParams('backdrop');
            if (options.quality === undefined) {
                options.quality = params.quality;
            }
            if (options.maxWidth === undefined) {
                options.maxWidth = params.maxWidth;
            }
        }

        // Extract primary backdrop tag for cache busting on image updates
        const backdropTag =
            item.BackdropImageTags && item.BackdropImageTags.length > 0
                ? item.BackdropImageTags[0]
                : item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0
                  ? item.ParentBackdropImageTags[0]
                  : null;

        // Assign tag parameter if not explicitly specified by caller
        if (backdropTag && !options.tag) {
            options.tag = backdropTag;
        }

        // Resolve item ID holding the backdrop image (self or parent)
        const backdropId =
            item.BackdropImageTags && item.BackdropImageTags.length > 0 ? item.Id : item.ParentBackdropItemId;

        // Construct and return final image URL via API client
        if (backdropId) {
            return api.getImageUrl(backdropId, 'Backdrop', options);
        }

        return null;
    }

    /**
     * Get a 'smart' backdrop URL for a person.
     * Tries the person's own backdrop first, then falls back to the backdrop
     * of their most significant work (Movie or Series).
     * @param {Object} person - The person object
     * @param {Array} works - List of works (items) associated with the person
     * @param {Object} options - Options for image URL generation
     * @returns {string|null} The backdrop URL
     */
    static getPersonBackdropUrl(person, works = [], options = null) {
        // ====================================================================
        // Person Backdrop Parameter Resolution
        // ====================================================================
        // Ensure imageService parameters are fully populated for person backdrops.
        // ====================================================================
        if (!options) {
            const params = imageService.getParams('backdrop');
            options = { maxWidth: params.maxWidth, quality: params.quality };
        } else {
            // Clone options object to prevent external mutation
            options = { ...options };
            const params = imageService.getParams('backdrop');
            if (options.quality === undefined) {
                options.quality = params.quality;
            }
            if (options.maxWidth === undefined) {
                options.maxWidth = params.maxWidth;
            }
        }

        // 1. Try Person's own backdrop
        if (person.BackdropImageTags && person.BackdropImageTags.length > 0) {
            if (!options.tag) {
                options.tag = person.BackdropImageTags[0];
            }
            return api.getImageUrl(person.Id, 'Backdrop', options);
        }

        // 2. Fallback: Try most recent Movie/Series with a backdrop
        if (works && works.length > 0) {
            const bestWork = works.find(
                (i) =>
                    (i.Type === 'Movie' || i.Type === 'Series') && i.BackdropImageTags && i.BackdropImageTags.length > 0
            );

            // Return work backdrop with tag query parameter
            if (bestWork) {
                if (!options.tag) {
                    options.tag = bestWork.BackdropImageTags[0];
                }
                return api.getImageUrl(bestWork.Id, 'Backdrop', options);
            }
        }

        return null;
    }

    /**
     * Preloads and applies a backdrop to a DOM element.
     * Sets the element's backgroundImage and handles fade-in opacity.
     * Also supports optional BlurHash decoding to display a color-accurate background instantly.
     * @param {HTMLElement} element - The target DOM element
     * @param {string} url - The backdrop image URL
     * @param {string} [blurHash=''] - Optional BlurHash string
     */
    static applyBackdrop(element, url, blurHash = '') {
        if (!element || !url) return;

        // Check if BlurHash is disabled globally (defaults to disabled on c26 / ancient Chrome)
        const blurhashPref = storage.getItem('litefin:disableBlurhash');
        const isBlurHashDisabled =
            blurhashPref !== null ? blurhashPref === 'true' : platformInfo.isAncientChrome;
        let canvas = null;

        // Check if only BlurHash backdrop mode is active
        const isOnlyBlurHashActive = storage.getItem('litefin:onlyBlurHashBackdrop') === 'true';

        if (isOnlyBlurHashActive && blurHash && !isBlurHashDisabled) {
            // Remove any pre-existing blurhash canvas to avoid stacking duplicates
            const oldCanvas = element.querySelector('.backdrop-blurhash');
            if (oldCanvas) oldCanvas.parentNode.removeChild(oldCanvas);

            // Make sure any pre-existing high-resolution background image is cleared
            element.style.backgroundImage = 'none';

            canvas = document.createElement('canvas');
            canvas.className = 'backdrop-blurhash blurhash-canvas';
            canvas.style.position = 'absolute';
            canvas.style.top = '0';
            canvas.style.left = '0';
            canvas.style.width = '100%';
            canvas.style.height = '100%';
            canvas.style.objectFit = 'cover';
            canvas.style.zIndex = '0';
            canvas.style.pointerEvents = 'none';
            canvas.style.opacity = '1';

            // Insert at the bottom to remain underneath layout overlays
            if (element.firstChild) {
                element.insertBefore(canvas, element.firstChild);
            } else {
                element.appendChild(canvas);
            }

            // Immediately make backdrop container visible so the blurhash shows
            element.style.opacity = '1';

            // Decodes the backdrop blurhash at low resolution asynchronously
            import('./BlurHashDecoder.js')
                .then(({ default: BlurHashDecoder }) => {
                    const pixels = BlurHashDecoder.decode(blurHash, 64, 36);
                    if (pixels && canvas) {
                        canvas.width = 64;
                        canvas.height = 36;
                        const ctx = canvas.getContext('2d');
                        const imageData = ctx.createImageData(64, 36);
                        imageData.data.set(pixels);
                        ctx.putImageData(imageData, 0, 0);
                    }
                })
                .catch((err) => log.error('Failed to decode backdrop blurhash', err));

            // Return immediately — DO NOT load the actual high-resolution image!
            return;
        }

        // Render BlurHash placeholder canvas if enabled
        if (blurHash && !isBlurHashDisabled) {
            // Remove any pre-existing blurhash canvas to avoid stacking duplicates
            const oldCanvas = element.querySelector('.backdrop-blurhash');
            if (oldCanvas) oldCanvas.parentNode.removeChild(oldCanvas);

            canvas = document.createElement('canvas');
            canvas.className = 'backdrop-blurhash blurhash-canvas';
            canvas.style.position = 'absolute';
            canvas.style.top = '0';
            canvas.style.left = '0';
            canvas.style.width = '100%';
            canvas.style.height = '100%';
            canvas.style.objectFit = 'cover';
            canvas.style.zIndex = '0';
            canvas.style.transition = 'opacity 500ms ease-out';
            canvas.style.pointerEvents = 'none';
            canvas.style.opacity = '1';

            // Insert at the bottom to remain underneath layout overlays
            if (element.firstChild) {
                element.insertBefore(canvas, element.firstChild);
            } else {
                element.appendChild(canvas);
            }

            // Immediately make backdrop container visible so the blurhash shows
            element.style.opacity = '1';

            // Decodes the backdrop blurhash at low resolution asynchronously
            import('./BlurHashDecoder.js')
                .then(({ default: BlurHashDecoder }) => {
                    const pixels = BlurHashDecoder.decode(blurHash, 64, 36);
                    if (pixels && canvas) {
                        canvas.width = 64;
                        canvas.height = 36;
                        const ctx = canvas.getContext('2d');
                        const imageData = ctx.createImageData(64, 36);
                        imageData.data.set(pixels);
                        ctx.putImageData(imageData, 0, 0);
                    }
                })
                .catch((err) => log.error('Failed to decode backdrop blurhash', err));
        }

        /*
         * ====================================================================
         * High-Resolution Backdrop Preload & Presentation Pipeline
         * ====================================================================
         * Sets the backdrop on the element and cleanly transitions from any
         * active BlurHash canvas. When reverse proxy custom headers are active,
         * resolves the image via CustomHeadersManager to acquire a local Blob URL.
         * Ensures that any fallback Blob URL loaded via img.src is accurately
         * assigned to element.style.backgroundImage rather than the failing URL.
         * ====================================================================
         */
        const loadBackdropImage = (effectiveUrl) => {
            const img = new Image();
            let decodedSrc = null;

            // When the backdrop image completes decoding, assign it to the DOM
            img.onload = () => {
                // Decode off the main thread before the image goes on screen: a CSS
                // background is otherwise decoded during raster and the page waits for
                // it (Samsung Tizen 9: 180 ms decode of a 1920 px backdrop -> 200 ms
                // commit while opening Details). Engines without decode() show it as before.
                if (typeof img.decode === 'function' && decodedSrc !== img.src) {
                    decodedSrc = img.src;
                    img.decode().then(img.onload, img.onload);
                    return;
                }
                // Ensure we use the resolved image source (captures fallback Blob URLs)
                const finalUrl = img.src || effectiveUrl;
                element.style.backgroundImage = `url('${finalUrl}')`;

                requestAnimationFrame(() => {
                    // Ensure backdrop container is fully visible
                    element.style.opacity = '1';

                    // Fade out and remove the BlurHash canvas cleanly
                    if (canvas) {
                        canvas.style.opacity = '0';
                        setTimeout(() => {
                            if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
                        }, 500);
                    }
                });
            };

            // Graceful error recovery: fallback to authenticated JS fetch if native fails
            img.onerror = () => {
                log.warn(`Failed to load backdrop from ${effectiveUrl}`);

                // If native direct request failed, fallback to authenticated JS fetch & blob
                if (customHeaders?.hasCustomHeaders?.() && (effectiveUrl === url || !img.src.startsWith('blob:'))) {
                    customHeaders
                        .resolveImageUrl(url, null, { bypassNative: true })
                        .then((blobUrl) => {
                            if (blobUrl && blobUrl !== url) {
                                img.src = blobUrl;
                            }
                        })
                        .catch(() => {});
                }
            };

            // Initiate image loading pipeline
            img.src = effectiveUrl;
        };

        // Check if custom reverse proxy headers are active for this server
        if (customHeaders?.hasCustomHeaders?.()) {
            // Check synchronous cache first
            const cached = customHeaders.getCachedBlobUrl(url);
            if (cached) {
                loadBackdropImage(cached);
            } else {
                // Asynchronously fetch with custom headers and convert to Blob URL
                customHeaders
                    .resolveImageUrl(url)
                    .then((resolvedUrl) => loadBackdropImage(resolvedUrl))
                    .catch(() => loadBackdropImage(url));
            }
        } else {
            // Standard direct load
            loadBackdropImage(url);
        }
    }

    /**
     * Clears the backdrop from an element (resets opacity and image).
     * @param {HTMLElement} element
     */
    static clearBackdrop(element) {
        if (!element) return;
        element.style.opacity = '0';
        // Optional: clear image after transition to avoid flash?
        // For now just clearing opacity is visually sufficient for fade-out.
        // We can clear the image after a timeout if needed.
        setTimeout(() => {
            element.style.backgroundImage = 'none';
        }, 500); // Match CSS transition time
    }
}

export default BackdropManager;
