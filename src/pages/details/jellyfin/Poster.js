import { platformInfo } from '../../../utils/PlatformInfo.js';
import { storage } from '../../../utils/StorageService.js';
import { customHeaders } from '../../../utils/CustomHeaders.js';

export function firstBlurHash(hashes) {
    if (!hashes) return '';
    const keys = Object.keys(hashes);
    return keys.length ? hashes[keys[0]] : '';
}

/** Retain native image loading with an authenticated blob retry on failure. */
export function mountPoster(posterContainer, posterUrl, { name, hashes, fallback, log, kind }) {
    const pref = storage.getItem('litefin:disableBlurhash');
    const disabled = pref !== null ? pref === 'true' : platformInfo.isAncientChrome;
    const posterBlurHash = disabled ? '' : firstBlurHash(hashes);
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
            .catch((err) =>
                log.error(
                    kind === 'person' ? 'Failed to decode person poster blurhash' : 'Failed to decode poster blurhash',
                    err
                )
            );
    }

    const showFallback = () => {
        // Ensure BlurHash placeholder canvas is removed when falling back
        if (posterCanvas && posterCanvas.parentNode) {
            posterCanvas.parentNode.removeChild(posterCanvas);
        }
        posterContainer.innerHTML = fallback();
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
            // Only the original direct image can start an authenticated retry.
            img.onerror = null;
            log.warn(`Failed to load ${kind} poster from ${effectivePosterUrl}`);
            // If native interception was used and the direct request failed, fallback to JS fetch & blob
            if (customHeaders?.hasCustomHeaders?.() && effectivePosterUrl === posterUrl) {
                customHeaders
                    .resolveImageUrl(posterUrl, null, { bypassNative: true })
                    .then((blobUrl) => {
                        if (blobUrl && blobUrl !== posterUrl) {
                            // A blob can fetch successfully and still fail to decode.
                            img.onerror = showFallback;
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
        img.alt = name;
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
}
