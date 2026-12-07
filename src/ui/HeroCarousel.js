/**
 * ============================================================================
 * Litefin Tizen - Hero Carousel Component
 * ============================================================================
 * A premium auto-scrolling hero section for the HomePage.
 * Handles content rendering, state transitions, and TV focus management.
 * ============================================================================
 */

import { api } from '../api/index.js';
import { eventBus } from '../core/EventBus.js';
import { focusManager } from '../ui/FocusManager.js';
import { i18n } from '../utils/i18n.js';
import { logger } from '../utils/Logger.js';
import { router } from '../core/Router.js';
import { storage } from '../utils/StorageService.js';
import { platformInfo } from '../utils/PlatformInfo.js';
import { imageService } from '../utils/ImageService.js';
import { shouldShowScore } from '../utils/visibility.js';
import { detailsIcons } from '../utils/Icons.js';
import { escapeHtml } from '../utils/Utils.js';
import { getMdbProviderInfo } from '../plugins/installed/mdblist-ratings/ratingsFormatter.js';
import { customHeaders } from '../utils/CustomHeaders.js';
import { pluginManager } from '../plugins/PluginManager.js';
import { idleGate } from '../utils/IdleGate.js';
import { markPerfOperation } from '../utils/PerfMarker.js';
import { scrollController } from './ScrollController.js';

const log = logger.create('HeroCarousel');

// A slide change rasters a new full-size backdrop (200-300 ms on Tizen) and holds
// every frame meanwhile, so auto-rotation only advances after this much idle time.
const ROTATE_IDLE_MS = 3000;

// Pre-baked immersive-performance hero (see _bakeBackdrop). Same stops as the CSS
// masks in hero-carousel.css: backdrop side fade (to the right, mirrored in RTL),
// slide bottom fade (.hero-item, per compact mode), BlurHash fill fade (to the top)
// and the fill vignette (to the right).
const BAKE_SIDE_FADE = [
    [0, 0],
    [0.08, 0.02],
    [0.18, 0.1],
    [0.3, 0.26],
    [0.44, 0.48],
    [0.58, 0.7],
    [0.7, 0.86],
    [0.82, 0.96],
    [0.92, 1]
];
const BAKE_ITEM_FADE = [
    [0.35, 1],
    [0.48, 0.96],
    [0.62, 0.75],
    [0.76, 0.38],
    [0.88, 0.08],
    [0.96, 0]
];
const BAKE_ITEM_FADE_COMPACT = [
    [0.3, 1],
    [0.44, 0.95],
    [0.58, 0.7],
    [0.72, 0.32],
    [0.84, 0.06],
    [0.94, 0]
];
const BAKE_FILL_FADE = [
    [0, 0],
    [0.06, 0.02],
    [0.16, 0.12],
    [0.28, 0.38],
    [0.42, 0.75],
    [0.58, 1]
];
const BAKE_VIGNETTE = [
    [0, 0.92],
    [0.16, 0.8],
    [0.36, 0.56],
    [0.58, 0.28],
    [0.78, 0.08],
    [0.92, 0]
];
// The fill canvas is drawn at scale(1.06) inside its wrap (see .hero-blurhash-fill-canvas)
const BAKE_FILL_SCALE = 1.06;

/**
 * Linear interpolation over [position, alpha] stops, clamped like CSS gradients.
 * @param {Array<Array<number>>} stops
 * @param {number} t - Position 0..1
 * @returns {number}
 */
function fadeAt(stops, t) {
    if (t <= stops[0][0]) return stops[0][1];
    for (let i = 1; i < stops.length; i++) {
        const [p1, a1] = stops[i];
        if (t <= p1) {
            const [p0, a0] = stops[i - 1];
            return a0 + ((a1 - a0) * (t - p0)) / (p1 - p0);
        }
    }
    return stops[stops.length - 1][1];
}

class HeroCarousel {
    constructor(options = {}) {
        // Filter out items lacking valid IDs to prevent broken image requests and routing errors
        this._items = (options.items || []).filter((item) => item && item.Id && item.Id !== '0');
        this._currentIndex = 0;
        this._timer = null;
        this._container = null;
        this._isFocused = false;
        // Where D-pad focus is ('hero' | 'row' | 'other'), null without focus (touch/pointer)
        this._focusZone = null;
        const savedInterval = storage.getItem('pref:heroCarouselInterval');
        this._autoScrollInterval = savedInterval ? parseInt(savedInterval, 10) : 8000; // Default 8s
        this._hideTimeoutId = null;
        this._indicatorTimeoutId = null;
        this._indicatorRafId = null;

        // Viewport visibility and progressive preloading state tracking
        this._isVisible = true;
        this._intersectionObserver = null;
        this._preloadTimeoutId = null;
        this._preloadIdleId = null;

        // Configurable preload intervals allowing snappy test cycles while keeping TV production safe
        // Lower default delay to 1200ms ensures slide preloading starts promptly post-splash
        this._initialPreloadDelay = options.initialPreloadDelay !== undefined ? options.initialPreloadDelay : 1200;
        this._preloadIntervalMs = options.preloadIntervalMs !== undefined ? options.preloadIntervalMs : 400;

        // Progressive queue for background slide preloading (1 slide every 400ms)
        this._pendingPreloadQueue = [];
        this._preloadQueueTimer = null;
        this._preloadQueueIdleTask = null;
        this._deferredLogoHeights = Object.create(null);

        // Timer identifier for warming next upcoming slide on active navigation
        this._upcomingPreloadTimerId = null;

        // ---------------------------------------------------------------------
        // Idle preload & retained off-DOM bitmap bookkeeping
        // ---------------------------------------------------------------------
        // Pre-decoded backdrop and logo Image instances are kept alive inside
        // `_retainedImages` and `_decodedBackdrops` so Chromium retains decoded
        // textures across slide changes without keeping offscreen <img> DOM nodes
        // mounted when idle (only the active slide's backdrop <img> stays in DOM).
        // ---------------------------------------------------------------------
        this._idlePreloadTask = null;
        this._preloadedSlides = Object.create(null);
        this._decodedBackdrops = Object.create(null);
        this._warmedSlides = Object.create(null);
        this._warmSlideRafId = null;
        this._warmSlideIndex = -1;
        this._retainedImages = [];
        this._stackPreloadTimerId = null;
        this._stackPreloadIdleTask = null;
        this._postScrollAutoStartTimerId = null;

        // Cached DOM node references populated in init() and cleared in destroy()
        // so navigation never re-queries the carousel DOM tree on keypress frames.
        this._slideItems = null;
        this._dotItems = null;
        this._slideBackdrops = null;
        this._slideBackdropImages = null;
        this._slideBlurhashCanvases = null;
        this._slideLogos = null;
        this._slideLogoContainers = null;

        // Cached storage preferences populated on first render/init to avoid
        // synchronous localStorage reads inside hot transition paths.
        this._carouselStyle = null;
        this._indicatorStyle = null;
        this._isCompact = null;
        this._isZoomEnabled = null;
        this._isAnimationEnabled = null;
        this._isBlurhashFill = null;

        // Bindings
        this._handleFocus = this._handleFocus.bind(this);
        this._handleBlur = this._handleBlur.bind(this);
    }

    /**
     * Reads and caches static hero carousel storage preferences once per
     * carousel instance so slide transitions avoid synchronous storage reads.
     *
     * @private
     */
    _loadCachedPrefs() {
        if (this._carouselStyle !== null) return;

        // Default carousel style is 'immersive-performance' for GPU compositing
        this._carouselStyle = storage.getItem('pref:heroCarouselStyle') || 'immersive-performance';
        this._indicatorStyle = storage.getItem('pref:heroCarouselIndicatorStyle') || 'dots';
        this._isCompact = storage.getItem('pref:heroCarouselCompact') !== 'false';
        this._isZoomEnabled = storage.getItem('pref:heroCarouselZoom') === 'true';
        this._isAnimationEnabled = storage.getItem('pref:heroCarouselIndicatorAnimation') !== 'false';
        // BlurHash ambient color fill is exclusive to Immersive (Performance) mode and disabled by default
        this._isBlurhashFill =
            this._carouselStyle === 'immersive-performance' &&
            storage.getItem('pref:heroCarouselBlurhashFill') === 'true';
    }

    /**
     * Render the carousel HTML structure
     */
    render() {
        if (!this._items || this._items.length === 0) return '';

        // Populate cached storage preferences once prior to rendering slides
        this._loadCachedPrefs();
        const carouselStyle = this._carouselStyle;
        const indicatorStyle = this._indicatorStyle;

        // Render slides and indicator elements
        const itemsHtml = this._items.map((item, index) => this._renderItem(item, index, carouselStyle)).join('');
        const dotsHtml = this._items
            .map(
                (_, index) =>
                    `<div class="hero-dot ${index === 0 ? 'active' : ''}" data-index="${index}"><div class="hero-dot-progress"></div></div>`
            )
            .join('');

        // Reuse cached layout configuration flags
        const isCompact = this._isCompact;
        const isZoomEnabled = this._isZoomEnabled;
        const isFocusGlow = storage.getItem('pref:heroCarouselFocusGlow') !== 'false';
        const isAnimationEnabled = this._isAnimationEnabled;
        const isBlurhashFill = this._isBlurhashFill;
        const intervalInSeconds = (this._autoScrollInterval / 1000).toFixed(1) + 's';

        let navArrowsHtml = '';
        // ---------------------------------------------------------------------
        // Interactive Carousel Navigation Arrows
        // ---------------------------------------------------------------------
        // Render navigation arrows across all platforms whenever multiple slides
        // exist. Arrows are styled with opacity: 0 and tabindex="-1" so they never
        // interfere with D-pad navigation, and smoothly reveal on mouse hover.
        // ---------------------------------------------------------------------
        if (this._items.length > 1) {
            navArrowsHtml = `
                <div class="hero-nav-arrows">
                    <button class="hero-arrow hero-arrow-left" aria-label="Previous" tabindex="-1">
                        <svg viewBox="0 0 24 24" width="36" height="36"><path fill="currentColor" d="M15.41 16.59L10.83 12l4.58-4.59L14 6l-6 6 6 6 1.41-1.41z"/></svg>
                    </button>
                    <button class="hero-arrow hero-arrow-right" aria-label="Next" tabindex="-1">
                        <svg viewBox="0 0 24 24" width="36" height="36"><path fill="currentColor" d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z"/></svg>
                    </button>
                </div>
            `;
        }

        // Apply compact to the container to manage external margins (Banner Mode)
        // Use with-zoom to conditionally apply the focus transform
        // Use with-blurhash-fill to apply background ambient fill styling
        // Use no-indicator-animation to disable the progress bar fill
        // Use indicator-${indicatorStyle} to switch between lines, dots, or progress pills
        return `
            <div id="hero-carousel-container" 
                 class="hero-carousel-container ${carouselStyle} indicator-${indicatorStyle} ${isCompact ? 'compact' : ''} ${isZoomEnabled ? 'with-zoom' : ''} ${isBlurhashFill ? 'with-blurhash-fill' : ''} ${!isAnimationEnabled ? 'no-indicator-animation' : ''} ${isFocusGlow ? '' : 'no-focus-glow'} focusable" 
                 style="--indicator-duration: ${intervalInSeconds}"
                 data-focus-class="hero-focused"
                 tabindex="0">
                <div class="hero-carousel">
                    <div class="hero-carousel-track">
                        ${itemsHtml}
                    </div>
                    ${
                        this._items.length > 1
                            ? `
                    <div class="hero-indicators">
                        ${dotsHtml}
                    </div>
                    `
                            : ''
                    }
                </div>
                ${navArrowsHtml}
            </div>
        `;
    }

    /**
     * Render a single hero item
     * @private
     */
    _renderItem(item, index, carouselStyle) {
        const isActive = index === 0;

        // Get optimized image parameters from ImageService based on style
        const params = imageService.getParams(`hero-${carouselStyle}`);

        // Resolve backdrop tag and source item ID (supports both item and parent series backdrops)
        const backdropTag =
            item.BackdropImageTags && item.BackdropImageTags.length > 0
                ? item.BackdropImageTags[0]
                : item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0
                  ? item.ParentBackdropImageTags[0]
                  : item.ImageTags?.Backdrop;

        // Fall back to parent backdrop ID when the child item lacks its own artwork
        const backdropItemId =
            item.BackdropImageTags && item.BackdropImageTags.length > 0
                ? item.Id
                : item.ParentBackdropItemId || item.Id;

        // Compile optimized backdrop URL with tag query for HTTP cache validation
        const backdropUrl = api.getImageUrl(backdropItemId, 'Backdrop', {
            maxWidth: params.maxWidth,
            quality: params.quality,
            tag: backdropTag
        });

        // Get Logo URL (prefer Logo, then ParentLogo)
        const logoTag = item.ImageTags?.Logo || item.ParentLogoImageTag;
        const logoItemId = item.ImageTags?.Logo ? item.Id : item.ParentLogoItemId || item.SeriesId;
        const useTextTitle = storage.getItem('pref:heroCarouselTextTitle') === 'true';

        let logoHtml = '';

        if (!useTextTitle && logoItemId && logoTag) {
            const logoParams = imageService.getParams('hero-logo');
            const isCompact =
                this._isCompact !== null ? this._isCompact : storage.getItem('pref:heroCarouselCompact') !== 'false';
            const dpr = window.devicePixelRatio || 1;
            const logoUrl = api.getImageUrl(logoItemId, 'Logo', {
                fillWidth: Math.round(400 * dpr),
                fillHeight: Math.round((isCompact ? 110 : 130) * dpr),
                quality: logoParams.quality,
                tag: logoTag
            });
            // -----------------------------------------------------------------
            // Progressive asset loading:
            // The active slide (index 0) loads its logo immediately via src.
            // Inactive slides store the URL in data-src to prevent the browser
            // from making 5-10 concurrent high-res image requests on mount.
            // -----------------------------------------------------------------
            const logoSrc = isActive ? `src="${logoUrl}"` : `data-src="${logoUrl}"`;
            logoHtml = `<div class="hero-logo-container"><img ${logoSrc} alt="" class="hero-logo"></div>`;
        } else {
            logoHtml = `<h1 class="hero-item-title">${escapeHtml(i18n.ensureBiDi(item.Name))}</h1>`;
        }

        // Meta Info Row
        const metaHtml = this._renderMetaHtml(item);

        // Resolve BlurHash for the hero backdrop and ambient fill background
        const blurHash = this._resolveBlurHash(item);
        // Ambient BlurHash fill is exclusive to the Immersive (Performance) style and off by default
        const isBlurhashFill =
            this._isBlurhashFill !== null
                ? this._isBlurhashFill
                : carouselStyle === 'immersive-performance' &&
                  storage.getItem('pref:heroCarouselBlurhashFill') === 'true';

        // ---------------------------------------------------------------------
        // Lazy Backdrop & BlurHash Texture Allocation
        // ---------------------------------------------------------------------
        // TV chipsets have limited GPU texture memory. If all 5-10 slides mount
        // with inline background-image, the browser decodes every full-screen
        // 1820px backdrop at once, starving the main thread during page load.
        // We set background-image exclusively for the active slide (index 0).
        // Inactive slides store the URL in data-backdrop and load just-in-time.
        // When reverse proxy headers are active, check native interception or cached Blob URL.
        // ---------------------------------------------------------------------
        const initialBackdrop = customHeaders?.hasCustomHeaders?.()
            ? customHeaders.hasNativeInterception?.(backdropUrl)
                ? backdropUrl
                : customHeaders.getCachedBlobUrl(backdropUrl) || null
            : backdropUrl;
        // Mount the backdrop <img> only on initial Slide 0; inactive slides keep
        // their backdrop off-DOM until pre-decoded and attached right before crossfade.
        const backdropImgHtml =
            isActive && initialBackdrop
                ? `<img class="hero-backdrop-img" src="${initialBackdrop}" decoding="async" alt="">`
                : '';

        return `
            <div class="hero-item ${isActive ? 'active' : ''}" data-index="${index}">
                ${
                    isBlurhashFill && blurHash
                        ? `
                    <div class="hero-blurhash-fill-wrap">
                        <canvas class="hero-blurhash-fill-canvas" data-blurhash="${blurHash}"></canvas>
                        <div class="hero-blurhash-fill-vignette"></div>
                    </div>
                `
                        : ''
                }
                <div class="hero-backdrop" data-backdrop="${backdropUrl}">
                    ${backdropImgHtml}
                    ${blurHash && isActive ? `<canvas class="hero-blurhash-canvas" data-blurhash="${blurHash}" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: cover; transition: opacity 500ms ease-out; z-index: 0; pointer-events: none; opacity: 1;"></canvas>` : ''}
                </div>
                <div class="hero-content">
                    ${logoHtml}
                    <div class="hero-meta-row">
                        ${metaHtml}
                    </div>
                    <div class="hero-description" tabindex="-1">${escapeHtml(i18n.ensureBiDi(item.Overview || ''))}</div>
                </div>
            </div>
        `;
    }

    /**
     * Builds the meta row (year, runtime, parental rating, scores) for a slide.
     * @param {Object} item - Hero item
     * @returns {string} HTML string
     * @private
     */
    _renderMetaHtml(item) {
        const year = item.ProductionYear || '';
        let runtimeText = '';
        if (item.RunTimeTicks) {
            const totalMinutes = Math.round(item.RunTimeTicks / 600000000);
            const hours = Math.floor(totalMinutes / 60);
            const minutes = totalMinutes % 60;
            runtimeText = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
        }

        // Ratings logic: Hide standard community score if MDBList ratings are available, but keep Parental Guide (OfficialRating).
        // Cached hero items keep their _mdbMetadata, so re-check the plugin and the hero preference at render time
        // in case either was turned off since the items were enriched.
        const mdbData = this._isMdbEnabled() ? item._mdbMetadata : null;
        const hasMdbRatings = mdbData && mdbData.ratings && mdbData.ratings.length > 0;
        const rating = item.OfficialRating;
        const starRating =
            !hasMdbRatings && item.CommunityRating && shouldShowScore(item)
                ? `${detailsIcons.ratingStar}${item.CommunityRating.toFixed(1)}`
                : '';

        let metaHtml = '';
        if (year) metaHtml += `<span class="hero-meta-item">${year}</span>`;
        if (runtimeText) metaHtml += `<span class="hero-meta-item">${runtimeText}</span>`;
        if (rating) metaHtml += `<span class="hero-meta-item hero-meta-badge">${rating}</span>`;
        if (starRating)
            metaHtml += `<span class="hero-meta-item hero-meta-star" style="color: #f5c518;">${starRating}</span>`;

        // Inject MDBList Metadata if present (Respect Score Visibility / Mystery Mode)
        if (mdbData && shouldShowScore(item)) {
            metaHtml += this._renderMdbMetadata(mdbData);
        }

        return metaHtml;
    }

    /**
     * Whether MDBList ratings should be shown on the hero (plugin enabled and hero preference on).
     * @returns {boolean}
     * @private
     */
    _isMdbEnabled() {
        return storage.getItem('pref:heroCarouselMdbList') !== 'false' && pluginManager.isEnabled('mdblist-ratings');
    }

    /**
     * Re-renders the meta rows in place, e.g. after MDBList ratings arrive
     * asynchronously once the plugin system finishes initializing.
     */
    refreshMeta() {
        if (!this._container) return;
        this._items.forEach((item, index) => {
            const row = this._container.querySelector(`.hero-item[data-index="${index}"] .hero-meta-row`);
            if (row) row.innerHTML = this._renderMetaHtml(item);
        });
    }

    /**
     * Updates the metadata DOM row of a single slide in place if its HTML has changed.
     * Avoids tearing down and re-rendering unaffected slides or non-active carousel DOM.
     *
     * @param {number} index - Slide index to update
     */
    updateSlideMeta(index) {
        if (!this._container || !this._items || !this._items[index]) return;
        const item = this._items[index];
        const row = this._container.querySelector(`.hero-item[data-index="${index}"] .hero-meta-row`);
        if (!row) return;

        const newHtml = this._renderMetaHtml(item);
        if (row.innerHTML !== newHtml) {
            row.innerHTML = newHtml;
        }
    }

    /**
     * Renders MDBList Ratings and Awards for the carousel row.
     * @private
     */
    _renderMdbMetadata(data) {
        if (!data) return '';

        let html = '';
        const assetBase = `${api.serverUrl}/Plugins/MdbListRatings/Assets/`;
        const features = data.features || null;
        const settings = data.settings || null;

        // 1. Render Ratings
        if (data.ratings && data.ratings.length > 0) {
            for (const rating of data.ratings) {
                // Resolve normalized provider info and precision formatting
                const provider = getMdbProviderInfo(
                    rating.source || rating.Source,
                    rating.value !== undefined ? rating.value : rating.Value,
                    rating.score !== undefined ? rating.score : rating.Score,
                    features,
                    settings
                );

                // Skip if formatting failed or no display text
                if (!provider || !provider.formattedText) continue;

                if (provider.assetName) {
                    const iconUrl = `${assetBase}${provider.assetName}`;
                    // Include onerror fallback to hide broken image icon cleanly on older 10.xx servers
                    html += `
                        <div class="hero-mdb-item" title="${provider.displayName}: ${provider.formattedText}">
                            <img src="${iconUrl}" class="hero-mdb-icon" alt="${provider.displayName}" onerror="this.onerror=null;this.style.display='none';" />
                            <span class="hero-mdb-value">${provider.formattedText}</span>
                        </div>
                    `;
                } else {
                    html += `
                        <div class="hero-mdb-item" title="${provider.displayName}: ${provider.formattedText}">
                            <span class="hero-mdb-icon star-emoji">⭐</span>
                            <span class="hero-mdb-value">${provider.formattedText}</span>
                        </div>
                    `;
                }
            }
        }

        return html;
    }

    /**
     * Helper to get provider info for MDBList ratings (backward-compatible delegate).
     * @private
     */
    _getMdbProviderInfo(source, value, score = null) {
        return getMdbProviderInfo(source, value, score);
    }
    /**
     * Initialize the component after it's in the DOM
     */
    init(el) {
        this._container = el || document.getElementById('hero-carousel-container');
        if (!this._container) return;

        // Populate cached storage prefs and static slide DOM node arrays once
        // so navigation transitions run in O(1) without querying or parsing storage.
        this._loadCachedPrefs();
        this._slideItems = Array.prototype.slice.call(this._container.querySelectorAll('.hero-item'));
        this._dotItems = Array.prototype.slice.call(this._container.querySelectorAll('.hero-dot'));
        this._slideBackdrops = this._slideItems.map((slide) => slide.querySelector('.hero-backdrop'));
        this._slideBackdropImages = this._slideBackdrops.map((backdrop) =>
            backdrop && typeof backdrop.querySelector === 'function'
                ? backdrop.querySelector('.hero-backdrop-img')
                : null
        );
        this._slideBlurhashCanvases = this._slideItems.map((slide) =>
            slide && typeof slide.querySelector === 'function' ? slide.querySelector('.hero-blurhash-canvas') : null
        );
        this._slideLogos = this._slideItems.map((slide) => slide.querySelector('.hero-logo'));
        this._slideLogoContainers = this._slideLogos.map((img) =>
            img && typeof img.closest === 'function' ? img.closest('.hero-logo-container') : null
        );

        // Flag to prevent accidental detail navigation when completing a swipe gesture
        this._suppressItemClick = false;

        // Enter key handling via native click (FocusManager triggers .click())
        this._container.addEventListener('click', (e) => {
            // Suppress navigation if user just completed a swipe gesture
            if (this._suppressItemClick) return;
            // Ignore direct clicks on navigation arrows or indicator dots
            if (e.target.closest('.hero-arrow') || e.target.closest('.hero-dot')) return;
            this._onItemClick();
        });

        // ---------------------------------------------------------------------
        // Native Touch Swipe & Gesture Tracking (Mobile & Tablet Ergonomics)
        // ---------------------------------------------------------------------
        // Implements horizontal swipe physics for touchscreen devices.
        // Pauses auto-scroll on touch, computes horizontal delta, and triggers
        // next() or previous() based on swipe direction while cleanly preserving
        // vertical scrolling for browsing home content rows below.
        // ---------------------------------------------------------------------
        let touchStartX = 0;
        let touchStartY = 0;
        let touchStartTime = 0;
        let isSwipingHorizontal = false;
        let swipeDeltaX = 0;

        const onTouchStart = (e) => {
            const touch = e.touches ? e.touches[0] : e;
            touchStartX = touch.clientX;
            touchStartY = touch.clientY;
            touchStartTime = Date.now();
            isSwipingHorizontal = false;
            swipeDeltaX = 0;
            // Temporarily pause auto-scroll during user interaction
            this._stopAutoScroll();
        };

        const onTouchMove = (e) => {
            const touch = e.touches ? e.touches[0] : e;
            const diffX = touch.clientX - touchStartX;
            const diffY = touch.clientY - touchStartY;

            // Classify dominant axis once movement passes minimum threshold
            if (!isSwipingHorizontal && Math.abs(diffX) > 10) {
                if (Math.abs(diffX) > Math.abs(diffY)) {
                    isSwipingHorizontal = true;
                }
            }

            if (isSwipingHorizontal) {
                swipeDeltaX = diffX;
            }
        };

        const onTouchEnd = () => {
            if (isSwipingHorizontal) {
                const isRtl = document.documentElement.dir === 'rtl';
                const timeDiff = Date.now() - touchStartTime;
                const minDistance = 35; // 35px threshold for deliberate swipe
                const velocity = Math.abs(swipeDeltaX) / Math.max(1, timeDiff);

                if (Math.abs(swipeDeltaX) >= minDistance || velocity > 0.25) {
                    // Suppress click so we don't accidentally navigate to details
                    this._suppressItemClick = true;
                    setTimeout(() => {
                        this._suppressItemClick = false;
                    }, 350);

                    // Navigate according to swipe direction and RTL setting
                    const isNext = isRtl ? swipeDeltaX > 0 : swipeDeltaX < 0;
                    if (isNext) {
                        this.next();
                    } else {
                        this.previous();
                    }
                }
            } else {
                // Resume timer if user just tapped without swiping
                this._updateAutoRotate();
            }

            isSwipingHorizontal = false;
            swipeDeltaX = 0;
        };

        const onTouchCancel = () => {
            isSwipingHorizontal = false;
            swipeDeltaX = 0;
            this._updateAutoRotate();
        };

        this._touchHandlers = { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
        this._container.addEventListener('touchstart', onTouchStart, { passive: true });
        this._container.addEventListener('touchmove', onTouchMove, { passive: true });
        this._container.addEventListener('touchend', onTouchEnd, { passive: true });
        this._container.addEventListener('touchcancel', onTouchCancel, { passive: true });

        // Indicator dots direct tap handling
        const indicators = this._container.querySelector('.hero-indicators');
        if (indicators) {
            indicators.addEventListener('click', (e) => {
                const dot = e.target.closest('.hero-dot');
                if (dot && dot.dataset.index !== undefined) {
                    e.stopPropagation();
                    const targetIndex = parseInt(dot.dataset.index, 10);
                    if (!isNaN(targetIndex)) {
                        this.goTo(targetIndex);
                    }
                }
            });
        }

        // Focus and Blur handling via section change events
        // since native focus is disabled in FocusManager.
        this._onFocusChanged = (element) => {
            const zone = this._focusZoneOf(element);
            const zoneChanged = zone !== this._focusZone;
            this._focusZone = zone;
            const isMe = element === this._container;
            if (isMe && !this._isFocused) {
                this._handleFocus();
            } else if (!isMe && this._isFocused) {
                this._handleBlur();
            } else if (zoneChanged) {
                this._updateAutoRotate();
            }
        };
        eventBus.on('focus:changed', this._onFocusChanged);

        // =========================================================================
        // Dynamic D-Pad Down Section Linker
        // =========================================================================
        // When focused on the hero carousel, pressing D-pad Down leaves the hero
        // section and enters the content rows below. In asynchronous and cached
        // environments, rows may finish rendering before, during, or after hero
        // initialization. Hardcoding leaveDown to null or a static ID causes focus
        // traps if the target is overwritten or unrendered.
        // This dynamic resolver evaluates the first live content row in real-time
        // when the down move is initiated, guaranteeing seamless bidirectional flow.
        // =========================================================================
        const dynamicLeaveDown = () => {
            // Respect any explicitly configured target if it is valid and registered
            const currentConfig = focusManager.getSectionConfig('home-hero');
            const explicit = currentConfig?.leaveDown;
            if (typeof explicit === 'string' && focusManager.getSectionConfig(explicit)) {
                return explicit;
            }
            if (typeof explicit === 'function' && explicit !== dynamicLeaveDown) {
                const result = explicit();
                if (result) return result;
            }

            const container = document.getElementById('home-rows');
            if (!container) return null;

            // Prioritize the topmost fully rendered (non-skeleton) content row
            const firstLive = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
            if (firstLive) {
                const rowId = firstLive.getAttribute('data-row-id');
                const sName = `home-row-${rowId}`;
                if (focusManager.getSectionConfig(sName)) return sName;
            }

            // Fallback: search all section elements with data-row-id in DOM order
            const allSections = container.querySelectorAll('section[data-row-id]');
            for (let i = 0; i < allSections.length; i++) {
                const rowId = allSections[i].getAttribute('data-row-id');
                const sName = `home-row-${rowId}`;
                if (focusManager.getSectionConfig(sName)) return sName;
            }

            return null;
        };

        // Register with focus manager with dynamic leaveDown resolution
        // Explicitly isolate selector to #hero-carousel-container so internal children
        // (such as dots, titles, or descriptions) are never targeted as separate focus stops
        focusManager.register('home-hero', this._container.parentElement, {
            orientation: 'horizontal',
            selector: '#hero-carousel-container',
            defaultFocusSelector: '#hero-carousel-container',
            onMove: (direction) => this._onMove(direction),
            leaveDown: dynamicLeaveDown,
            leaveLeft: 'sidebar'
        });

        // ---------------------------------------------------------------------
        // Seamless Focus Handover & Restoration
        // ---------------------------------------------------------------------
        // When the real hero carousel replaces the initial loading skeleton in
        // the DOM via innerHTML, any previous focus placed on the skeleton container
        // becomes detached from the document. We detect if the hero section was
        // the active section or if focus was orphaned/inside the placeholder, and
        // immediately re-bind focus to this newly rendered live carousel container.
        // ---------------------------------------------------------------------
        const currentActive = focusManager.getActiveSection();
        const currentFocused = focusManager.getFocused();
        const isFocusOrphaned =
            !currentFocused ||
            !document.contains(currentFocused) ||
            (this._container.parentElement && this._container.parentElement.contains(currentFocused));

        if (
            (currentActive === 'home-hero' || isFocusOrphaned || this._container.classList.contains('hero-focused')) &&
            !focusManager.isTrapped()
        ) {
            focusManager.setActiveSection('home-hero', false);
            focusManager.focusElement(this._container, { instantScroll: true, skipScroll: true });
            this._handleFocus();
        }

        // ---------------------------------------------------------------------
        // Pointer & Mouse Click Navigation for Carousel Arrows
        // ---------------------------------------------------------------------
        // Binds previous and next slide transitions on mouse click events.
        // Works seamlessly across all platforms when buttons exist in the DOM.
        // ---------------------------------------------------------------------
        const leftBtn = this._container.querySelector('.hero-arrow-left');
        const rightBtn = this._container.querySelector('.hero-arrow-right');
        if (leftBtn && rightBtn) {
            leftBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.previous();
            });
            rightBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.next();
            });
        }

        // Start auto-scroll (if the Auto-Rotate setting allows it where focus is)
        this._focusZone = this._focusZoneOf(focusManager.getFocused());
        if (this._shouldRotate()) {
            this._startAutoScroll();
        } else {
            this._updateAutoRotate();
        }

        // =========================================================================
        // Dynamic Visual Weight Adaptation for Hero Logos
        // =========================================================================
        // Calculate the natural aspect ratio of the loaded hero logo image.
        // Cap the height dynamically to keep the layout visually balanced:
        // - Tall/square logos get more height (up to 130px) to remain legible.
        // - Wide/short logos shrink in container height to eliminate vertical gaps.
        // =========================================================================
        // Adjust only slides whose logo src is already eager (slide 0 on mount).
        // Deferred logos (slides 1..N) size themselves inside _preloadSlide().
        const isCompact = this._isCompact;
        for (let idx = 0; idx < this._slideLogos.length; idx++) {
            const img = this._slideLogos[idx];
            if (!img) continue;

            const logoContainer = this._slideLogoContainers[idx];
            const adjustHeight = () => {
                // Skip layout mutation until intrinsic dimensions are actually known
                if (!logoContainer || !img.naturalWidth || !img.naturalHeight) return;

                const aspect = img.naturalWidth / img.naturalHeight || 1;
                const maxW = 400; // max-width of .hero-logo in CSS
                const maxHeight = isCompact ? 110 : 130;
                const minHeight = isCompact ? 50 : 60;

                const targetHeight = maxW / aspect;
                const containerHeight = Math.min(maxHeight, Math.max(minHeight, Math.round(targetHeight)));
                const heightCss = `${containerHeight}px`;
                if (logoContainer.style.height !== heightCss) {
                    logoContainer.style.height = heightCss;
                }
            };

            if (img.complete && img.naturalWidth > 0) {
                adjustHeight();
            } else if (img.getAttribute('src')) {
                img.onload = adjustHeight;
            }
        }

        // ────────────────────────────────────────────────────────────────────
        // BlurHash Background Placeholders for Hero Carousel items
        // ────────────────────────────────────────────────────────────────────
        const canvases = this._container.querySelectorAll('.hero-blurhash-canvas');
        canvases.forEach((canvas) => {
            const hash = canvas.dataset.blurhash;
            if (!hash) return;

            // Resolve the parent backdrop element
            const heroBackdrop = canvas.closest('.hero-backdrop');
            if (!heroBackdrop) return;

            // Resolve the backdrop image URL from existing <img> or data-backdrop
            const existingImg =
                typeof heroBackdrop.querySelector === 'function'
                    ? heroBackdrop.querySelector('.hero-backdrop-img')
                    : null;
            const url =
                (existingImg && (existingImg.currentSrc || existingImg.getAttribute('src') || existingImg.src)) ||
                heroBackdrop.dataset.backdrop;
            if (!url) return;

            // -----------------------------------------------------------------
            // Helper: Dismiss BlurHash canvas cleanly and prevent late redraws
            // -----------------------------------------------------------------
            const dismissCanvas = (immediate = false) => {
                canvas.dataset.dismissed = 'true';
                if (immediate) {
                    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
                    return;
                }
                canvas.style.opacity = '0';
                setTimeout(() => {
                    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
                }, 500);
            };

            // -----------------------------------------------------------------
            // If the backdrop image already decoded from cache, dismiss at once
            // -----------------------------------------------------------------
            if (existingImg && existingImg.complete && existingImg.naturalWidth > 0) {
                dismissCanvas(true);
                return;
            }

            // -----------------------------------------------------------------
            // Hook load events so the placeholder fades as soon as bitmap paints
            // -----------------------------------------------------------------
            if (existingImg) {
                existingImg.addEventListener('load', () => dismissCanvas(false), { once: true });
                existingImg.addEventListener('error', () => dismissCanvas(true), { once: true });
            } else {
                const img = new Image();
                img.onload = () => {
                    if (typeof requestAnimationFrame === 'function') {
                        requestAnimationFrame(() => dismissCanvas(false));
                    } else {
                        dismissCanvas(false);
                    }
                };
                img.onerror = () => dismissCanvas(true);
                img.src = url;
            }

            // -----------------------------------------------------------------
            // Decode blurhash at low resolution asynchronously, from an idle task
            // -----------------------------------------------------------------
            idleGate.runWhenIdle(
                () => {
                    // Abort if the real backdrop image already loaded or canvas faded
                    const backdropImg = heroBackdrop.querySelector('.hero-backdrop-img');
                    const isBackdropLoaded =
                        (backdropImg && backdropImg.complete && backdropImg.naturalWidth > 0) ||
                        (this._decodedBackdrops && this._decodedBackdrops[0]);
                    if (canvas.dataset.dismissed === 'true' || canvas.style.opacity === '0' || isBackdropLoaded) {
                        dismissCanvas(true);
                        return;
                    }

                    import('../utils/BlurHashDecoder.js')
                        .then(({ default: BlurHashDecoder }) => {
                            // Secondary check: verify canvas state after dynamic import resolves
                            if (
                                canvas.dataset.dismissed === 'true' ||
                                canvas.style.opacity === '0' ||
                                !canvas.isConnected
                            ) {
                                dismissCanvas(true);
                                return;
                            }
                            const pixels = BlurHashDecoder.decode(hash, 64, 36);
                            if (
                                pixels &&
                                canvas &&
                                canvas.isConnected &&
                                canvas.style.opacity !== '0' &&
                                canvas.dataset.dismissed !== 'true'
                            ) {
                                canvas.width = 64;
                                canvas.height = 36;
                                const ctx = canvas.getContext('2d');
                                const imageData = ctx.createImageData(64, 36);
                                imageData.data.set(pixels);
                                ctx.putImageData(imageData, 0, 0);
                            }
                        })
                        .catch((err) => log.error('Failed to decode hero blurhash', err));
                },
                1200,
                0
            );
        });

        // ────────────────────────────────────────────────────────────────────
        // Ambient BlurHash Background Color Fill for Active Slide
        // ────────────────────────────────────────────────────────────────────
        // Exclusive to the Immersive (Performance) style and disabled by default.
        // Extracts ambient colors from BlurHash to fill any empty canvas area.
        // ────────────────────────────────────────────────────────────────────
        if (this._isBlurhashFill) {
            const activeSlide =
                this._slideItems[this._currentIndex] || this._container.querySelector('.hero-item.active');
            if (activeSlide) {
                this._decodeBlurhashFill(activeSlide);
            }
        }

        // ---------------------------------------------------------------------
        // Viewport Visibility Observer (Off-screen CPU/GPU Suspension)
        // ---------------------------------------------------------------------
        // When the user scrolls down into content rows on the home page, the
        // carousel is no longer visible. Running background auto-scroll transitions
        // and crossfade animations off-screen steals CPU/GPU cycles and causes
        // frame drops during vertical row navigation. We suspend the timer when
        // off-screen and defer resume until vertical scrolling settles completely.
        // ---------------------------------------------------------------------
        if ('IntersectionObserver' in window) {
            this._intersectionObserver = new IntersectionObserver(
                (entries) => {
                    for (let i = 0; i < entries.length; i++) {
                        const entry = entries[i];
                        const isIntersecting =
                            typeof entry.isIntersecting === 'boolean'
                                ? entry.isIntersecting
                                : entry.intersectionRatio > 0 ||
                                  (Boolean(entry.intersectionRect) &&
                                      (entry.intersectionRect.width > 0 || entry.intersectionRect.height > 0));
                        const isVisible = isIntersecting && entry.intersectionRatio > 0.15;
                        if (this._isVisible !== isVisible) {
                            this._isVisible = isVisible;
                            if (!isVisible) {
                                log.debug('Hero carousel off-screen; suspending timer');
                                this._cancelObserverScrollFinish();
                                this._stopAutoScroll();
                            } else if (!this._timer && !this._isFocused) {
                                log.debug('Hero carousel visible; resuming timer');
                                // Never synchronously mutate progress bars or start timers inside
                                // scroll frames; wait for scroll:finished + 200ms settle window.
                                if (
                                    typeof window !== 'undefined' &&
                                    window.__scrollController &&
                                    window.__scrollController.isAnimating
                                ) {
                                    if (!this._observerScrollFinishHandler) {
                                        this._observerScrollFinishHandler = () => {
                                            this._observerScrollFinishHandler = null;
                                            this._schedulePostScrollAutoStart(200);
                                        };
                                        eventBus.once('scroll:finished', this._observerScrollFinishHandler);
                                    }
                                } else {
                                    this._schedulePostScrollAutoStart(200);
                                }
                            }
                        }
                    }
                },
                { threshold: [0, 0.15] }
            );
            this._intersectionObserver.observe(this._container);
        }

        // ---------------------------------------------------------------------
        // Active Slide Mount & Staggered Inactive Preload Scheduling
        // ---------------------------------------------------------------------
        // Slide 0 is guaranteed to be the visible slide on mount, so its backdrop
        // starts loading/decoding immediately. Inactive slides (1..N) are strictly
        // suppressed during the first 3 seconds after mount to prevent freeze storms
        // while row descriptors and MDBList metadata populate.
        // ---------------------------------------------------------------------
        this._preloadSlide(0);

        // Gate background idle preloading of subsequent slides behind a 3000ms
        // quiet window after mount, processing strictly 1 slide every 400ms.
        this._scheduleStackPreload(1, this._initialPreloadDelay);
        this._scheduleIdlePreload(this._initialPreloadDelay);
    }

    /**
     * Staggers off-thread backdrop + logo decoding for stacked slides (indices
     * 1..N) one slide every 400ms behind idleGate so preloading pauses safely
     * behind the splash screen and during active scrolling.
     *
     * @param {number} index - Slide index to schedule next
     * @param {number} [delay] - Initial quiet window before starting
     * @private
     */
    _scheduleStackPreload(index, delay) {
        if (!this._container) return;
        const count = this._slideItems ? this._slideItems.length : this._items ? this._items.length : 0;
        if (index >= count) return;

        this._cancelStackPreload();

        const interval = delay !== undefined ? delay : this._preloadIntervalMs || 400;

        // Wait interval between slide dispatches, then gate execution via idleGate so
        // preloads wait for splash dismissal and any in-flight scroll animation.
        this._stackPreloadTimerId = setTimeout(() => {
            this._stackPreloadTimerId = null;
            if (!this._container) return;

            this._stackPreloadIdleTask = idleGate.runWhenIdle(
                () => {
                    this._stackPreloadIdleTask = null;
                    if (!this._container) return;

                    // Abort or reschedule if scrolling or during active crossfade
                    const isScrollAnimating = () =>
                        typeof window !== 'undefined' &&
                        window.__scrollController &&
                        window.__scrollController.isAnimating;
                    if (isScrollAnimating() || this._hideTimeoutId) {
                        this._scheduleStackPreload(index, this._preloadIntervalMs || 400);
                        return;
                    }

                    this._preloadSlide(index);
                    this._scheduleStackPreload(index + 1, this._preloadIntervalMs || 400);
                },
                interval >= 1000 ? 1000 : 100,
                interval >= 1000 ? 2500 : 800
            );
        }, interval);
    }

    /**
     * Clean up resources
     */
    destroy() {
        // Pause timer
        this._stopAutoScroll();

        // Cancel any in-flight indicator animation frame or timeout
        if (this._indicatorRafId) {
            cancelAnimationFrame(this._indicatorRafId);
            this._indicatorRafId = null;
        }
        if (this._indicatorTimeoutId) {
            clearTimeout(this._indicatorTimeoutId);
            this._indicatorTimeoutId = null;
        }
        if (this._hideTimeoutId) {
            clearTimeout(this._hideTimeoutId);
            this._hideTimeoutId = null;
        }
        if (this._preloadTimeoutId) {
            clearTimeout(this._preloadTimeoutId);
            this._preloadTimeoutId = null;
        }
        if (this._idlePreloadTask) {
            idleGate.cancel(this._idlePreloadTask);
            this._idlePreloadTask = null;
        }
        if (this._preloadIdleId && 'cancelIdleCallback' in window) {
            window.cancelIdleCallback(this._preloadIdleId);
            this._preloadIdleId = null;
        }
        // Cancel staggered stacked-slide preload timer and idle task
        this._cancelStackPreload();
        this._cancelPreloadQueue();
        this._cancelWarmSlideGpuCache();
        if (this._upcomingPreloadTimerId) {
            clearTimeout(this._upcomingPreloadTimerId);
            this._upcomingPreloadTimerId = null;
        }
        if (this._postScrollAutoStartTimerId) {
            clearTimeout(this._postScrollAutoStartTimerId);
            this._postScrollAutoStartTimerId = null;
        }
        if (this._intersectionObserver) {
            this._intersectionObserver.disconnect();
            this._intersectionObserver = null;
        }
        this._cancelObserverScrollFinish();
        if (this._scrollFinishHandler) {
            eventBus.off('scroll:finished', this._scrollFinishHandler);
            this._scrollFinishHandler = null;
        }
        if (this._onFocusChanged) {
            eventBus.off('focus:changed', this._onFocusChanged);
        }
        if (this._container && this._touchHandlers) {
            this._container.removeEventListener('touchstart', this._touchHandlers.onTouchStart);
            this._container.removeEventListener('touchmove', this._touchHandlers.onTouchMove);
            this._container.removeEventListener('touchend', this._touchHandlers.onTouchEnd);
            this._container.removeEventListener('touchcancel', this._touchHandlers.onTouchCancel);
            this._touchHandlers = null;
        }
        // Release retained decoded Image references and cached DOM elements
        this._retainedImages = [];
        this._decodedBackdrops = Object.create(null);
        this._warmedSlides = Object.create(null);
        this._slideItems = null;
        this._dotItems = null;
        this._slideBackdrops = null;
        this._slideBackdropImages = null;
        this._slideBlurhashCanvases = null;
        this._slideLogos = null;
        this._slideLogoContainers = null;
        this._container = null;
        focusManager.unregister('home-hero');
    }

    /**
     * Handle internal moves (switching slides)
     * @private
     */
    _onMove(direction) {
        const isRtl = document.documentElement.dir === 'rtl';

        // Map physical directions to logical navigation based on current layout
        const backDir = isRtl ? 'right' : 'left';
        const forwardDir = isRtl ? 'left' : 'right';

        if (direction === backDir) {
            if (this._currentIndex > 0) {
                this.previous();
                return true; // Handled internally
            }
            return false; // Leave towards sidebar (Left in LTR, Right in RTL)
        }

        if (direction === forwardDir) {
            this.next();
            return true; // Handled internally
        }

        return false; // Up/Down handles by FocusManager (leaveDown)
    }

    /**
     * Start the auto-scroll timer
     * @param {Object} [options={}]
     * @param {boolean} [options.resetIndicator=true] - Whether to reset an already-active indicator dot
     * @private
     */
    _startAutoScroll(options = {}) {
        this._stopAutoScroll();
        if (this._items.length <= 1) return;

        // Bypassed if carousel is currently suspended off-screen
        if (this._isVisible === false) return;
        this._setRotationPaused(false);

        // Reset the visual progress bar to stay in sync with the JS timer ONLY
        // when restarting on an already-active dot (e.g. re-focusing carousel).
        // When goTo() just activated a brand-new dot, avoid stripping/re-adding
        // .active 40ms later since that triggers a duplicate width transition.
        const indicatorStyle =
            this._indicatorStyle !== null
                ? this._indicatorStyle
                : storage.getItem('pref:heroCarouselIndicatorStyle') || 'dots';
        const isAnimationEnabled =
            this._isAnimationEnabled !== null
                ? this._isAnimationEnabled
                : storage.getItem('pref:heroCarouselIndicatorAnimation') !== 'false';
        const shouldResetIndicator = options.resetIndicator !== false;
        if (indicatorStyle === 'progress' && isAnimationEnabled && shouldResetIndicator) {
            this._resetIndicatorAnimation();
        }

        this._timer = setInterval(() => {
            if (!idleGate.isUserIdle(ROTATE_IDLE_MS)) {
                // Postpone this slide; restart the progress bar so it matches.
                if (indicatorStyle === 'progress' && isAnimationEnabled) this._resetIndicatorAnimation();
                return;
            }
            this.next();
        }, this._autoScrollInterval);
    }

    /**
     * Stop the auto-scroll timer
     * @private
     */
    _stopAutoScroll() {
        if (this._postScrollAutoStartTimerId) {
            clearTimeout(this._postScrollAutoStartTimerId);
            this._postScrollAutoStartTimerId = null;
        }
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
    }

    /**
     * Defers auto-scroll startup out of the immediate `scroll:finished` or
     * visibility callback turn so restarting progress indicator animations
     * never bundles into ScrollController's finish long-task window.
     *
     * @param {number} [delayMs=60] - Settle window before resuming timer
     * @private
     */
    _schedulePostScrollAutoStart(delayMs = 60) {
        if (this._postScrollAutoStartTimerId) {
            clearTimeout(this._postScrollAutoStartTimerId);
        }
        this._postScrollAutoStartTimerId = setTimeout(() => {
            this._postScrollAutoStartTimerId = null;
            if (!this._container || !this._isVisible) return;

            // A second scroll can begin inside the settle window (e.g. the user
            // taps Down again 100ms after the first stop). Re-check the live
            // scroll state here instead of trusting the earlier visibility
            // callback: restarting the timer would reset indicator classes and
            // inject style/DOM work straight into ScrollController._step.
            const sc = typeof window !== 'undefined' ? window.__scrollController : null;
            if (sc && sc.isAnimating) {
                this._cancelObserverScrollFinish();
                this._observerScrollFinishHandler = () => {
                    this._observerScrollFinishHandler = null;
                    this._schedulePostScrollAutoStart(200);
                };
                eventBus.once('scroll:finished', this._observerScrollFinishHandler);
                return;
            }

            if (this._shouldRotate() && (this._isFocused || !this._timer)) {
                this._startAutoScroll();
            }
        }, delayMs);
    }

    /**
     * Restart the CSS animation on the current dot.
     *
     * IMPORTANT: We must NOT use `void el.offsetWidth` to restart the
     * animation — that forces a synchronous layout reflow on the main
     * thread (50-150ms on Tizen) which blocks CSS transitions from
     * starting on the same frame. Instead we split remove → add across
     * two animation frames. The browser will commit the 'remove' paint
     * in frame N and the 'add' in frame N+1, giving CSS a clean state
     * transition without ever touching layout.
     * @private
     */
    _resetIndicatorAnimation() {
        if (!this._container) return;

        // Bypassed completely for static indicator styles (Lines and Dots)
        const indicatorStyle =
            this._indicatorStyle !== null
                ? this._indicatorStyle
                : storage.getItem('pref:heroCarouselIndicatorStyle') || 'dots';
        if (indicatorStyle !== 'progress') return;

        // Retrieve cached dot indicators (fallback query only if called pre-init)
        const dots = this._dotItems || this._container.querySelectorAll('.hero-dot');
        const currentDot = dots[this._currentIndex];
        if (!currentDot) return;

        // --------------------------------------------------------------------
        // Cleanup existing timers or animation frames to prevent double-firing
        // --------------------------------------------------------------------
        if (this._indicatorRafId) {
            cancelAnimationFrame(this._indicatorRafId);
            this._indicatorRafId = null;
        }
        if (this._indicatorTimeoutId) {
            clearTimeout(this._indicatorTimeoutId);
            this._indicatorTimeoutId = null;
        }

        // --------------------------------------------------------------------
        // Restart only the fill. Removing .active from the dot also shrank the
        // pill to a dot and grew it back, which flickered on every restart.
        // --------------------------------------------------------------------
        const progress =
            typeof currentDot.querySelector === 'function' ? currentDot.querySelector('.hero-dot-progress') : null;
        if (progress && progress.style) {
            progress.style.animation = 'none';
            this._indicatorTimeoutId = setTimeout(() => {
                this._indicatorTimeoutId = null;
                progress.style.animation = '';
            }, 40);
            return;
        }

        // --------------------------------------------------------------------
        // Stop current animation immediately by removing the active class
        // --------------------------------------------------------------------
        currentDot.classList.remove('active');

        // --------------------------------------------------------------------
        // Re-add the class on a macro-task boundary (setTimeout) instead of
        // requestAnimationFrame. On Tizen/TV WebKit platforms, if the element
        // is off-screen or during scrolling, requestAnimationFrame can be
        // coalesced or skipped, leaving the progress bar stuck at width 0.
        // A short setTimeout guarantees the browser registers the removal.
        // --------------------------------------------------------------------
        this._indicatorTimeoutId = setTimeout(() => {
            this._indicatorTimeoutId = null;
            currentDot.classList.add('active');
        }, 40); // 40ms is a safe window (~2-3 frames) to ensure rendering pipeline updates
    }

    /**
     * Preload images for a specific slide by index
     * Loads backdrop and logo images so they're ready for display
     * @private
     */
    _preloadSlide(index) {
        const items = this._slideItems || this._container.querySelectorAll('.hero-item');
        const item = items[index];
        if (!item) return;

        // Deduplicate: a slide is only preloaded once. Sequential stack preload
        // and idle sweeps can both reach the same index.
        if (this._preloadedSlides[index]) return;
        this._preloadedSlides[index] = true;

        // Helper to gently fade out Slide 0's BlurHash overlay once decoded
        const fadeBlurhashCanvas = (immediate = false) => {
            const canvas = this._slideBlurhashCanvases
                ? this._slideBlurhashCanvases[index]
                : typeof item.querySelector === 'function'
                  ? item.querySelector('.hero-blurhash-canvas')
                  : null;
            if (!canvas) return;
            canvas.dataset.dismissed = 'true';
            if (immediate) {
                if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
                return;
            }
            canvas.style.opacity = '0';
            setTimeout(() => {
                if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
            }, 500);
        };

        // Preload and retain off-DOM backdrop Image instance
        const backdrop = this._slideBackdrops ? this._slideBackdrops[index] : item.querySelector('.hero-backdrop');
        if (backdrop && backdrop.dataset && backdrop.dataset.backdrop && !this._decodedBackdrops[index]) {
            const url = backdrop.dataset.backdrop;
            const existingImg =
                (this._slideBackdropImages && this._slideBackdropImages[index]) ||
                (typeof backdrop.querySelector === 'function' ? backdrop.querySelector('.hero-backdrop-img') : null);

            /*
             * Creates/decodes the slide's backdrop <img> off-DOM, retains a reference
             * in _retainedImages/_decodedBackdrops, and attaches it immediately ONLY
             * if this slide is currently active (inactive slides attach on goTo()).
             */
            const applyBackdrop = (effectiveUrl) => {
                const img = existingImg || new Image();
                if (!existingImg) {
                    img.className = 'hero-backdrop-img';
                    img.alt = '';
                }
                this._retainImage(img);
                this._decodedBackdrops[index] = img;

                let applied = false;
                const commitBackdrop = () => {
                    if (applied) return;

                    // -----------------------------------------------------------------
                    // Active slide check: visible hero backdrop must mount immediately
                    // -----------------------------------------------------------------
                    // If this slide is the one currently in view, mount its backdrop
                    // and dismiss the blurhash placeholder without waiting for user idle.
                    // Stacking or background warming for inactive slides (1..N) pauses
                    // while the user is actively scrolling rows.
                    // -----------------------------------------------------------------
                    const isActiveSlide = index === this._currentIndex;
                    if (!isActiveSlide) {
                        const isScrolling =
                            (scrollController && scrollController.isAnimating) ||
                            (typeof window !== 'undefined' &&
                                window.__scrollController &&
                                window.__scrollController.isAnimating);
                        const isUserActive = !idleGate.isBootLocked() && idleGate.isUserActive(1500);
                        if (isScrolling || isUserActive) {
                            idleGate.runWhenIdle(commitBackdrop, 1500, 3000);
                            return;
                        }
                    }

                    applied = true;
                    if (!this._container || backdrop.dataset.backdrop !== url) return;

                    if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.commitBackdrop');
                    // Keep inactive slides detached so off-screen DOM stays minimal;
                    // goTo() swaps _decodedBackdrops[index] in synchronously.
                    if (index === this._currentIndex) {
                        this._mountBackdropImage(backdrop, img);
                    } else {
                        // Warm Skia/GPU bitmap and layer caches for inactive slides in the
                        // background so Pass #1 of goTo() avoids synchronous first-paint stalls.
                        this._warmSlideGpuCache(index);
                    }
                    fadeBlurhashCanvas(false);
                };

                // -----------------------------------------------------------------
                // Decoding and load handler setup:
                // Only bind img.onload if img.decode is not available so that
                // decode() has full priority without racing or dispatching early.
                // -----------------------------------------------------------------
                const hasDecode = typeof img.decode === 'function';
                if (!hasDecode) {
                    img.onload = commitBackdrop;
                }

                // Handle backdrop loading failure with authenticated JS fetch fallback
                img.onerror = () => {
                    if (customHeaders?.hasCustomHeaders?.() && (effectiveUrl === url || !img.src.startsWith('blob:'))) {
                        customHeaders
                            .resolveImageUrl(url, null, { bypassNative: true })
                            .then((blobUrl) => {
                                if (blobUrl && blobUrl !== url) {
                                    img.src = blobUrl;
                                    if (typeof img.decode === 'function') {
                                        img.decode()
                                            .then(commitBackdrop)
                                            .catch(() => {
                                                if (img.complete && img.naturalWidth > 0) {
                                                    commitBackdrop();
                                                } else {
                                                    fadeBlurhashCanvas(true);
                                                }
                                            });
                                    }
                                } else {
                                    fadeBlurhashCanvas(true);
                                }
                            })
                            .catch(() => fadeBlurhashCanvas(true));
                    } else {
                        fadeBlurhashCanvas(true);
                    }
                };

                // Request async decoding before triggering network fetch
                if ('decoding' in img) {
                    img.decoding = 'async';
                }

                // Avoid re-assigning identical src on pre-rendered Slide 0 <img>
                const currentSrcAttr = typeof img.getAttribute === 'function' ? img.getAttribute('src') : img.src;
                if (!existingImg || currentSrcAttr !== effectiveUrl) {
                    img.src = effectiveUrl;
                }

                // -----------------------------------------------------------------
                // Decode off the critical transition path so bitmap pixels are warm
                // -----------------------------------------------------------------
                if (hasDecode) {
                    img.decode()
                        .then(commitBackdrop)
                        .catch(() => {
                            // If decode rejected or aborted on older TV WebKit, verify
                            // whether the bitmap completed anyway or wire up onload.
                            if (img.complete && img.naturalWidth > 0) {
                                commitBackdrop();
                            } else {
                                img.onload = commitBackdrop;
                            }
                        });
                } else if (img.complete && img.naturalWidth > 0) {
                    commitBackdrop();
                }
            };

            // Resolve via customHeaders if reverse proxy credentials are required
            if (customHeaders?.hasCustomHeaders?.()) {
                const cached = customHeaders.getCachedBlobUrl(url);
                if (cached) {
                    applyBackdrop(cached);
                } else {
                    customHeaders
                        .resolveImageUrl(url)
                        .then(applyBackdrop)
                        .catch(() => applyBackdrop(url));
                }
            } else {
                applyBackdrop(url);
            }
        }

        // Load logo image if deferred and retain reference across slide switches
        const logo = this._slideLogos ? this._slideLogos[index] : item.querySelector('.hero-logo');
        if (logo) {
            this._retainImage(logo);
        }
        if (logo && logo.dataset && logo.dataset.src && !logo.src) {
            const container =
                this._slideLogoContainers && this._slideLogoContainers[index]
                    ? this._slideLogoContainers[index]
                    : logo.closest('.hero-logo-container');

            // Recalculate natural aspect ratio container height once deferred logo loads
            const adjustLogoHeight = () => {
                if (container && logo.naturalWidth > 0 && logo.naturalHeight > 0) {
                    const aspect = logo.naturalWidth / logo.naturalHeight || 1;
                    const isCompact =
                        this._isCompact !== null
                            ? this._isCompact
                            : storage.getItem('pref:heroCarouselCompact') !== 'false';
                    const maxW = 400; // max-width of .hero-logo in CSS
                    const maxHeight = isCompact ? 110 : 130;
                    const minHeight = isCompact ? 50 : 60;

                    const targetHeight = maxW / aspect;
                    const containerHeight = Math.min(maxHeight, Math.max(minHeight, Math.round(targetHeight)));
                    const heightCss = `${containerHeight}px`;
                    if (container.style.height !== heightCss) {
                        container.style.height = heightCss;
                    }
                }
            };

            let logoDone = false;
            const finalizeLogo = () => {
                if (logoDone) return;

                // -----------------------------------------------------------------
                // Active slide check: visible header layout must adjust immediately
                // -----------------------------------------------------------------
                // The active slide logo height should calculate as soon as its image
                // loads so layout jumps are avoided. Inactive slides (1..N) defer
                // adjustments while the user is actively scrolling rows.
                // -----------------------------------------------------------------
                const isActiveSlide = index === this._currentIndex;
                if (!isActiveSlide) {
                    const isScrolling =
                        (scrollController && scrollController.isAnimating) ||
                        (typeof window !== 'undefined' &&
                            window.__scrollController &&
                            window.__scrollController.isAnimating);
                    const isUserActive = !idleGate.isBootLocked() && idleGate.isUserActive(1500);
                    if (isScrolling || isUserActive) {
                        idleGate.runWhenIdle(finalizeLogo, 1500, 3000);
                        return;
                    }
                }

                logoDone = true;
                if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.finalizeLogo');
                adjustLogoHeight();
            };

            /*
             * Applies the resolved logo source URL, decodes off-thread when available,
             * and adjusts container height once dimensions are ready.
             */
            const applyLogo = (effectiveUrl) => {
                if ('decoding' in logo) {
                    logo.decoding = 'async';
                }
                const hasLogoDecode = typeof logo.decode === 'function';
                if (!hasLogoDecode) {
                    logo.onload = finalizeLogo;
                }
                logo.src = effectiveUrl;
                if (hasLogoDecode) {
                    logo.decode()
                        .then(finalizeLogo)
                        .catch(() => {
                            if (logo.complete && logo.naturalWidth > 0) {
                                finalizeLogo();
                            }
                        });
                } else if (logo.complete) {
                    finalizeLogo();
                }
            };

            // Fallback for logo images if native network request fails
            logo.onerror = () => {
                if (customHeaders?.hasCustomHeaders?.() && !logo.dataset.nativeFallbackTried) {
                    logo.dataset.nativeFallbackTried = 'true';
                    customHeaders
                        .resolveImageUrl(logo.dataset.src, null, { bypassNative: true })
                        .then((blobUrl) => {
                            if (blobUrl && blobUrl !== logo.dataset.src) {
                                logo.removeAttribute('crossorigin');
                                logo.src = blobUrl;
                                if (typeof logo.decode === 'function') {
                                    logo.decode()
                                        .then(finalizeLogo)
                                        .catch(() => {
                                            if (logo.complete && logo.naturalWidth > 0) {
                                                finalizeLogo();
                                            }
                                        });
                                }
                            }
                        })
                        .catch(() => {});
                }
            };

            // Resolve via customHeaders if reverse proxy credentials are required
            if (customHeaders?.hasCustomHeaders?.()) {
                const cached = customHeaders.getCachedBlobUrl(logo.dataset.src);
                if (cached) {
                    applyLogo(cached);
                } else {
                    customHeaders
                        .resolveImageUrl(logo.dataset.src)
                        .then(applyLogo)
                        .catch(() => applyLogo(logo.dataset.src));
                }
            } else {
                applyLogo(logo.dataset.src);
            }
        }
    }

    /**
     * Schedules an idle preload sweep for slides around the active index.
     * Supports configurations beyond the initial stacked preloads while
     * keeping goTo() strictly a class toggle.
     *
     * @param {number} [delay=800] - Quiet window required before the sweep runs
     * @private
     */
    _scheduleIdlePreload(delay = 800) {
        // Deduplicate: one pending sweep is enough, it covers the whole window.
        if (this._idlePreloadTask) return;
        if (!this._container || this._items.length === 0) return;

        this._idlePreloadTask = idleGate.runWhenIdle(
            () => {
                this._idlePreloadTask = null;
                if (!this._container) return;

                // Keep preloading & height adjustments off the active 1000ms CSS crossfade.
                if (this._hideTimeoutId) {
                    this._scheduleIdlePreload(350);
                    return;
                }

                if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.idlePreload');
                const count = this._items.length;
                const start = Math.max(0, this._currentIndex - 1);
                const end = Math.min(count - 1, this._currentIndex + 2);

                // Build strictly ordered queue for neighbor slides (1 slide every 400ms)
                // instead of invoking this._preloadSlide(i) in a single synchronous burst
                const queue = [];
                for (let i = start; i <= end; i++) {
                    if (i !== this._currentIndex && !this._preloadedSlides[i] && queue.indexOf(i) === -1) {
                        queue.push(i);
                    }
                }

                // Preload wrap-around neighbors when parked at boundary slides
                if (count > 2) {
                    if (
                        this._currentIndex === 0 &&
                        !this._preloadedSlides[count - 1] &&
                        queue.indexOf(count - 1) === -1
                    ) {
                        queue.push(count - 1);
                    } else if (
                        this._currentIndex === count - 1 &&
                        !this._preloadedSlides[0] &&
                        queue.indexOf(0) === -1
                    ) {
                        queue.push(0);
                    }
                }

                // Append any remaining un-preloaded slides to ensure full coverage
                for (let i = 0; i < count; i++) {
                    if (i !== this._currentIndex && !this._preloadedSlides[i] && queue.indexOf(i) === -1) {
                        queue.push(i);
                    }
                }

                // Dispatch slides strictly one slide every 400ms via progressive queue
                this._startPreloadQueue(queue);

                // Ambient BlurHash fills: the active slide, then the neighbours in this
                // window (~1 ms each on Tizen 9), so switching slides shows the colours
                // at once instead of black for a second.
                const isBlurhashFill =
                    this._isBlurhashFill !== null
                        ? this._isBlurhashFill
                        : (storage.getItem('pref:heroCarouselStyle') || 'immersive-performance') ===
                              'immersive-performance' && storage.getItem('pref:heroCarouselBlurhashFill') === 'true';
                if (isBlurhashFill) {
                    const slides = this._slideItems || this._container.querySelectorAll('.hero-item');
                    if (slides && slides[this._currentIndex]) {
                        this._decodeBlurhashFill(slides[this._currentIndex]);
                    }
                    const wrapIndex = this._currentIndex === 0 ? count - 1 : this._currentIndex === count - 1 ? 0 : -1;
                    for (let i = 0; i < count; i++) {
                        if (i !== this._currentIndex && ((i >= start && i <= end) || i === wrapIndex) && slides[i]) {
                            this._decodeBlurhashFill(slides[i], true);
                        }
                    }
                }
            },
            delay,
            2500
        );
    }

    /**
     * Initiates the progressive background preload queue.
     *
     * @param {number[]} queue - Array of slide indices to preload
     * @private
     */
    _startPreloadQueue(queue) {
        this._cancelPreloadQueue();
        if (!queue || queue.length === 0) return;
        this._pendingPreloadQueue = queue.slice();
        this._processNextPreloadQueueItem();
    }

    /**
     * Cancels any pending queue timers, idle tasks, and clears remaining items.
     *
     * @private
     */
    _cancelPreloadQueue() {
        if (this._preloadQueueTimer) {
            clearTimeout(this._preloadQueueTimer);
            this._preloadQueueTimer = null;
        }
        if (this._preloadQueueIdleTask) {
            idleGate.cancel(this._preloadQueueIdleTask);
            this._preloadQueueIdleTask = null;
        }
        this._pendingPreloadQueue = [];
    }

    /**
     * Pops and preloads the next slide from the queue, spacing subsequent
     * dispatches by 400ms to yield control to the compositor and user navigation.
     *
     * @private
     */
    _processNextPreloadQueueItem() {
        if (!this._container || this._pendingPreloadQueue.length === 0) return;

        // Abort / reschedule if user is scrolling or slide crossfade is active
        const isScrollAnimating = () =>
            typeof window !== 'undefined' && window.__scrollController && window.__scrollController.isAnimating;
        if (isScrollAnimating() || this._hideTimeoutId) {
            this._preloadQueueTimer = setTimeout(() => {
                this._preloadQueueTimer = null;
                this._processNextPreloadQueueItem();
            }, this._preloadIntervalMs || 400);
            return;
        }

        const nextIndex = this._pendingPreloadQueue.shift();
        if (nextIndex !== undefined && !this._preloadedSlides[nextIndex]) {
            this._preloadSlide(nextIndex);
        }

        // Schedule next slide dispatch if queue still has items
        if (this._pendingPreloadQueue.length > 0) {
            const interval = this._preloadIntervalMs || 400;
            this._preloadQueueTimer = setTimeout(() => {
                this._preloadQueueTimer = null;
                this._preloadQueueIdleTask = idleGate.runWhenIdle(
                    () => {
                        this._preloadQueueIdleTask = null;
                        this._processNextPreloadQueueItem();
                    },
                    100,
                    0
                );
            }, interval);
        }
    }

    /**
     * Retains a decoded Image reference so Chromium keeps its bitmap warm across
     * slide changes and offscreen vertical scrolling until destroy() runs.
     *
     * @param {HTMLImageElement} img
     * @private
     */
    _retainImage(img) {
        if (!img || !this._retainedImages) return;
        if (this._retainedImages.indexOf(img) === -1) {
            this._retainedImages.push(img);
        }
    }

    /**
     * Cancels both the 100ms spacing timer and the idleGate handle for
     * background stacked slide preloading.
     *
     * @private
     */
    _cancelStackPreload() {
        if (this._stackPreloadTimerId) {
            clearTimeout(this._stackPreloadTimerId);
            this._stackPreloadTimerId = null;
        }
        if (this._stackPreloadIdleTask) {
            idleGate.cancel(this._stackPreloadIdleTask);
            this._stackPreloadIdleTask = null;
        }
    }

    /**
     * Detaches the deferred IntersectionObserver scroll:finished handler if active.
     *
     * @private
     */
    _cancelObserverScrollFinish() {
        if (this._observerScrollFinishHandler) {
            eventBus.off('scroll:finished', this._observerScrollFinishHandler);
            this._observerScrollFinishHandler = null;
        }
    }

    /**
     * Cancels any in-flight two-frame GPU surface warming pass and detaches
     * any non-active backdrop <img> it temporarily mounted.
     *
     * @param {number} [keepIndex=-1] - Optional incoming active index whose warmed <img> should remain attached
     * @private
     */
    _cancelWarmSlideGpuCache(keepIndex = -1) {
        if (this._warmSlideRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this._warmSlideRafId);
            this._warmSlideRafId = null;
        }
        const prevWarmIdx = this._warmSlideIndex;
        this._warmSlideIndex = -1;
        if (prevWarmIdx < 0) return;

        const warmItem = this._slideItems ? this._slideItems[prevWarmIdx] : null;
        if (warmItem && warmItem.classList) {
            warmItem.classList.remove('hero-item--gpu-warm');
        }
        // Keep the warmed <img> attached if goTo() is activating this exact slide
        if (
            prevWarmIdx !== this._currentIndex &&
            prevWarmIdx !== keepIndex &&
            this._slideBackdrops &&
            this._decodedBackdrops
        ) {
            const backdrop = this._slideBackdrops[prevWarmIdx];
            const img = this._decodedBackdrops[prevWarmIdx];
            if (backdrop && img && img.parentNode === backdrop && typeof backdrop.removeChild === 'function') {
                backdrop.removeChild(img);
            }
        }
    }

    /**
     * Briefly composites one pre-decoded inactive slide for two animation frames
     * behind the active slide (via `.hero-item--gpu-warm`), forcing Chromium to
     * scale/upload the backdrop texture and rasterize text/logo layers before its
     * first `goTo()` transition, then detaches the `<img>` again so vertical
     * scrolling never carries extra inactive DOM layers.
     *
     * @param {number} index - Slide index to warm
     * @private
     */
    _warmSlideGpuCache(index) {
        if (typeof requestAnimationFrame !== 'function') return;
        if (!this._container || index === this._currentIndex || this._warmedSlides[index]) return;

        const items =
            this._slideItems ||
            (typeof this._container.querySelectorAll === 'function'
                ? this._container.querySelectorAll('.hero-item')
                : null);
        const item = items ? items[index] : null;
        const backdrop = this._slideBackdrops ? this._slideBackdrops[index] : null;
        const img = this._decodedBackdrops ? this._decodedBackdrops[index] : null;
        if (!item || !backdrop || !img) return;

        // Only warm one inactive slide at a time
        this._cancelWarmSlideGpuCache();

        const isScrollAnimating = () =>
            typeof window !== 'undefined' && window.__scrollController && window.__scrollController.isAnimating;

        this._warmSlideRafId = requestAnimationFrame(() => {
            this._warmSlideRafId = null;
            if (!this._container || index === this._currentIndex || this._hideTimeoutId || isScrollAnimating()) {
                return;
            }

            // Stage slide briefly at near-zero opacity behind active slide so Chromium
            // uploads GPU textures instead of culling opacity: 0 layers.
            this._warmSlideIndex = index;
            this._mountBackdropImage(backdrop, img);
            if (item.classList) {
                item.classList.add('hero-item--gpu-warm');
            }

            // Wait two frames for commit + GPU composite before detaching again
            this._warmSlideRafId = requestAnimationFrame(() => {
                this._warmSlideRafId = null;
                this._warmSlideRafId = requestAnimationFrame(() => {
                    this._warmSlideRafId = null;
                    if (!this._container) return;

                    if (item.classList) {
                        item.classList.remove('hero-item--gpu-warm');
                    }
                    if (
                        index !== this._currentIndex &&
                        img.parentNode === backdrop &&
                        typeof backdrop.removeChild === 'function'
                    ) {
                        backdrop.removeChild(img);
                    }
                    this._warmedSlides[index] = true;
                    if (this._warmSlideIndex === index) {
                        this._warmSlideIndex = -1;
                    }
                });
            });
        });
    }

    /**
     * Inserts a backdrop <img> inside `.hero-backdrop` ahead of any active BlurHash
     * canvas overlay, avoiding duplicate DOM mutations if already attached.
     *
     * @param {Element} backdrop
     * @param {HTMLImageElement} img
     * @private
     */
    _mountBackdropImage(backdrop, img) {
        if (!backdrop || !img) return;
        if (img.parentNode !== backdrop) {
            // Place behind any active .hero-blurhash-canvas overlay while fading out
            if (typeof backdrop.insertBefore === 'function' && 'firstChild' in backdrop) {
                backdrop.insertBefore(img, backdrop.firstChild);
            } else if (typeof backdrop.appendChild === 'function') {
                backdrop.appendChild(img);
            }

            // Sync parentNode for minimal test DOM stubs without full child-tracking
            if (img.parentNode !== backdrop) {
                img.parentNode = backdrop;
            }
        }
        this._bakeBackdrop(backdrop, img);
    }

    /**
     * True when the hero is drawn with pre-baked fades (immersive-performance
     * without the Ken Burns zoom, whose moving image can't be baked). Modern-tier
     * engines only and not in Low VRAM mode: the baked canvases hold every slide's
     * picture in memory, and older TVs keep the upstream CSS masks until it is
     * measured there.
     * @returns {boolean}
     * @private
     */
    _canBake() {
        const cls = this._container && this._container.classList;
        if (!cls || !cls.contains('immersive-performance') || cls.contains('with-zoom')) return false;
        if (platformInfo.isLegacyEngine || platformInfo.layoutTier !== 'modern') return false;
        const root = typeof document !== 'undefined' ? document.documentElement : null;
        return !(root && root.getAttribute && root.getAttribute('data-low-vram') === 'true');
    }

    /**
     * Draws the backdrop with its side and bottom fades once into a canvas, at the
     * image's own resolution (CSS scales it like the <img>). Masked full-size
     * layers are re-rasterized on the TV CPU whenever their tiles were dropped,
     * e.g. each time the hero scrolls back into view (~100 ms stalls on Tizen 9);
     * a canvas is a plain bitmap copy. Once baked, the slide drops its CSS masks.
     *
     * @param {Element} backdrop
     * @param {HTMLImageElement} img
     * @private
     */
    _bakeBackdrop(backdrop, img, fromIdle = false) {
        if (!this._canBake() || typeof document === 'undefined' || typeof backdrop.querySelector !== 'function') {
            return;
        }
        const existing = backdrop.querySelector('.hero-backdrop-baked');
        if (existing && existing._bakedFrom === img.src) return;

        if (!img.complete || !img.naturalWidth) {
            if (typeof img.addEventListener === 'function') {
                img.addEventListener('load', () => this._bakeBackdrop(backdrop, img), { once: true });
            }
            return;
        }
        // Let the BlurHash placeholder finish fading out over the masked image first
        if (backdrop.querySelector('.hero-blurhash-canvas')) {
            setTimeout(() => this._container && this._bakeBackdrop(backdrop, img), 600);
            return;
        }
        // Inactive slides are baked when the user is idle: drawImage decodes the image on
        // the main thread (30-45 ms per slide on Tizen 9), which stalled Home's first frames.
        const slide = backdrop.parentNode;
        if (!fromIdle && slide && slide.classList && !slide.classList.contains('active')) {
            if (!backdrop._bakeQueued) {
                backdrop._bakeQueued = true;
                idleGate.runWhenIdle(
                    () => {
                        backdrop._bakeQueued = false;
                        if (this._container) this._bakeBackdrop(backdrop, img, true);
                    },
                    800,
                    0
                );
            }
            return;
        }

        const boxW = backdrop.clientWidth;
        const boxH = backdrop.clientHeight;
        if (!boxW || !boxH) return;

        const canvas = existing || document.createElement('canvas');
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (!ctx) return;

        try {
            // object-fit: cover with the <img>'s object-position, at the image's own scale
            const cover = Math.max(boxW / img.naturalWidth, boxH / img.naturalHeight);
            // Up to the screen's device pixels, never above the image's own resolution
            const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
            const k = Math.min(dpr, 1 / cover);
            const w = Math.max(1, Math.round(boxW * k));
            const h = Math.max(1, Math.round(boxH * k));
            const pos = (getComputedStyle(img).objectPosition || '50% 50%').split(' ').map((v) => {
                const n = parseFloat(v);
                return v.indexOf('%') > 0 && !isNaN(n) ? n / 100 : 0.5;
            });
            canvas.className = 'hero-backdrop-baked';
            canvas.width = w;
            canvas.height = h;
            const dw = img.naturalWidth * cover * k;
            const dh = img.naturalHeight * cover * k;
            ctx.drawImage(img, (w - dw) * pos[0], (h - dh) * (pos[1] === undefined ? 0.5 : pos[1]), dw, dh);

            const rtl = document.documentElement.dir === 'rtl';
            ctx.globalCompositeOperation = 'destination-in';
            const side = ctx.createLinearGradient(rtl ? w : 0, 0, rtl ? 0 : w, 0);
            BAKE_SIDE_FADE.forEach(([at, a]) => side.addColorStop(at, `rgba(0, 0, 0, ${a})`));
            ctx.fillStyle = side;
            ctx.fillRect(0, 0, w, h);
            const bottom = ctx.createLinearGradient(0, 0, 0, h);
            this._itemFade().forEach(([at, a]) => bottom.addColorStop(at, `rgba(0, 0, 0, ${a})`));
            ctx.fillStyle = bottom;
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = 'source-over';
        } catch (err) {
            log.warn('Backdrop bake failed, keeping CSS masks:', err);
            return;
        }

        canvas._bakedFrom = img.src;
        if (!existing) backdrop.appendChild(canvas);
        backdrop.classList.add('hero-backdrop--baked');
        const item = backdrop.parentNode;
        if (item && item.classList) {
            this._bakeFill(item);
            item.classList.add('hero-item--baked');
        }
    }

    /**
     * Bottom fade of a slide (.hero-item mask) for the current compact mode.
     * @returns {Array<Array<number>>}
     * @private
     */
    _itemFade() {
        return this._container.classList.contains('compact') ? BAKE_ITEM_FADE_COMPACT : BAKE_ITEM_FADE;
    }

    /**
     * Moves the slide's bottom fade (which the item mask applied) into the
     * BlurHash fill and its vignette. The mask faded the slide as one group
     * (backdrop over vignette over fill), so each layer gets the fade m times
     * the share of it the layers above let through: m(1 - a) / (1 - a m) per
     * layer above with alpha a. That matches the masked result exactly. The
     * fill pixels keep their own fade; the vignette gets a small pre-faded
     * image instead of its gradient. Safe before or after the fill is decoded.
     * @param {Element} item - .hero-item
     * @private
     */
    _bakeFill(item) {
        const wrap = item.querySelector && item.querySelector('.hero-blurhash-fill-wrap');
        if (!wrap) return;
        const canvas = wrap.querySelector('.hero-blurhash-fill-canvas');
        const backdrop = item.querySelector('.hero-backdrop');
        const W = wrap.clientWidth;
        const H = wrap.clientHeight;
        if (!W || !H || !backdrop || !backdrop.clientWidth) return;
        const itemFade = this._itemFade();
        const rtl = document.documentElement.dir === 'rtl';
        const bdLeft = backdrop.getBoundingClientRect().left - wrap.getBoundingClientRect().left;
        const bdWidth = backdrop.clientWidth;

        // Group fade split per layer at a screen point (x, y in wrap pixels)
        const layerFades = (x, y) => {
            const m = fadeAt(itemFade, y / H);
            const t = (x - bdLeft) / bdWidth;
            const back = t < 0 || t > 1 ? 0 : fadeAt(BAKE_SIDE_FADE, rtl ? 1 - t : t);
            const vig = fadeAt(BAKE_VIGNETTE, rtl ? 1 - x / W : x / W);
            const below = (fade, a) => (a * fade >= 1 ? fade : (fade * (1 - a)) / (1 - a * fade));
            const mVig = below(m, back);
            return { vig, mVig, mFill: below(mVig, vig) };
        };

        if (canvas && canvas._fillPixels && !canvas._fillBaked) {
            const { pixels, width, height } = canvas._fillPixels;
            const data = new Uint8ClampedArray(pixels);
            // object-fit: cover (centred) and scale(1.06) about the centre, as in CSS
            const s = Math.max(W / width, H / height);
            const offX = (W - width * s) / 2;
            const offY = (H - height * s) / 2;
            for (let r = 0; r < height; r++) {
                const yBox = offY + (r + 0.5) * s;
                const own = fadeAt(BAKE_FILL_FADE, 1 - yBox / H);
                const y = H / 2 + (yBox - H / 2) * BAKE_FILL_SCALE;
                for (let c = 0; c < width; c++) {
                    const x = W / 2 + (offX + (c + 0.5) * s - W / 2) * BAKE_FILL_SCALE;
                    data[(r * width + c) * 4 + 3] = Math.round(255 * own * layerFades(x, y).mFill);
                }
            }
            const ctx = canvas.getContext('2d');
            const imageData = ctx.createImageData(width, height);
            imageData.data.set(data);
            ctx.putImageData(imageData, 0, 0);
            canvas._fillBaked = true;
        }

        const vignette = wrap.querySelector('.hero-blurhash-fill-vignette');
        if (vignette && !vignette._baked) {
            const key = [rtl, itemFade === BAKE_ITEM_FADE_COMPACT, W, H, Math.round(bdLeft), bdWidth].join('|');
            if (!this._bakedVignette || this._bakedVignette.key !== key) {
                const vw = 96;
                const vh = 54;
                const vc = document.createElement('canvas');
                vc.width = vw;
                vc.height = vh;
                const vctx = vc.getContext('2d');
                const img = vctx.createImageData(vw, vh);
                for (let r = 0; r < vh; r++) {
                    for (let c = 0; c < vw; c++) {
                        const { vig, mVig } = layerFades(((c + 0.5) / vw) * W, ((r + 0.5) / vh) * H);
                        img.data[(r * vw + c) * 4 + 3] = Math.round(255 * vig * mVig);
                    }
                }
                vctx.putImageData(img, 0, 0);
                this._bakedVignette = { key, url: vc.toDataURL() };
            }
            vignette.style.background = `url(${this._bakedVignette.url}) 0 0 / 100% 100% no-repeat`;
            vignette._baked = true;
        }
        wrap.classList.add('hero-fill--baked');
    }

    /**
     * Attaches the pre-decoded (or creates a fallback) backdrop <img> onto a slide
     * right before `goTo()` transitions it to active.
     *
     * @param {number} index - Target slide index
     * @private
     */
    _attachBackdrop(index) {
        const backdrop = this._slideBackdrops ? this._slideBackdrops[index] : null;
        if (!backdrop) return;

        let img = this._decodedBackdrops ? this._decodedBackdrops[index] : null;
        if (!img && this._slideBackdropImages && this._slideBackdropImages[index]) {
            img = this._slideBackdropImages[index];
        } else if (!img && typeof backdrop.querySelector === 'function') {
            img = backdrop.querySelector('.hero-backdrop-img');
        }

        if (!img) {
            const rawUrl = backdrop.dataset ? backdrop.dataset.backdrop : null;
            if (!rawUrl) return;
            const resolvedUrl = customHeaders?.hasCustomHeaders?.()
                ? customHeaders.hasNativeInterception?.(rawUrl)
                    ? rawUrl
                    : customHeaders.getCachedBlobUrl(rawUrl) || null
                : rawUrl;
            if (!resolvedUrl) return;

            img = new Image();
            img.className = 'hero-backdrop-img';
            img.alt = '';
            if ('decoding' in img) {
                img.decoding = 'async';
            }
            img.src = resolvedUrl;
            this._retainImage(img);
            if (this._decodedBackdrops) {
                this._decodedBackdrops[index] = img;
            }
        }

        this._mountBackdropImage(backdrop, img);
    }

    /**
     * Attaches and begins loading the logo for a slide if still deferred,
     * adjusting its container height as soon as dimensions are resolved.
     *
     * @param {number} index - Slide index
     * @private
     */
    _attachSlideLogo(index) {
        const logo = this._slideLogos ? this._slideLogos[index] : null;
        if (!logo) return;

        this._retainImage(logo);

        const container =
            this._slideLogoContainers && this._slideLogoContainers[index]
                ? this._slideLogoContainers[index]
                : typeof logo.closest === 'function'
                  ? logo.closest('.hero-logo-container')
                  : null;

        // Deduplicate preload flag for this slide so background queues do not re-request
        this._preloadedSlides[index] = true;

        // If the logo has already loaded (e.g. from background preload), adjust height immediately
        if (logo.complete && logo.naturalWidth > 0) {
            if (container) {
                const aspect = logo.naturalWidth / logo.naturalHeight || 1;
                const isCompact = this._isCompact !== null ? this._isCompact : true;
                const maxW = 400;
                const maxHeight = isCompact ? 110 : 130;
                const minHeight = isCompact ? 50 : 60;
                const targetHeight = maxW / aspect;
                const containerHeight = Math.min(maxHeight, Math.max(minHeight, Math.round(targetHeight)));
                const heightCss = `${containerHeight}px`;
                if (container.style.height !== heightCss) {
                    container.style.height = heightCss;
                }
            }
            return;
        }

        // If still deferred on data-src, initiate load immediately for active slide
        if (logo.dataset && logo.dataset.src && !logo.src) {
            const url = logo.dataset.src;
            const adjustLogoHeight = () => {
                if (container && logo.naturalWidth > 0 && logo.naturalHeight > 0) {
                    const aspect = logo.naturalWidth / logo.naturalHeight || 1;
                    const isCompact = this._isCompact !== null ? this._isCompact : true;
                    const maxW = 400;
                    const maxHeight = isCompact ? 110 : 130;
                    const minHeight = isCompact ? 50 : 60;
                    const targetHeight = maxW / aspect;
                    const containerHeight = Math.min(maxHeight, Math.max(minHeight, Math.round(targetHeight)));
                    const heightCss = `${containerHeight}px`;
                    if (container.style.height !== heightCss) {
                        container.style.height = heightCss;
                    }
                }
            };

            const applyLogo = (effectiveUrl) => {
                if ('decoding' in logo) {
                    logo.decoding = 'async';
                }
                const hasLogoDecode = typeof logo.decode === 'function';
                if (!hasLogoDecode) {
                    logo.onload = adjustLogoHeight;
                }
                logo.src = effectiveUrl;
                if (hasLogoDecode) {
                    logo.decode()
                        .then(adjustLogoHeight)
                        .catch(() => {
                            if (logo.complete && logo.naturalWidth > 0) {
                                adjustLogoHeight();
                            }
                        });
                } else if (logo.complete) {
                    adjustLogoHeight();
                }
            };

            if (customHeaders?.hasCustomHeaders?.()) {
                const cached = customHeaders.getCachedBlobUrl(url);
                if (cached) {
                    applyLogo(cached);
                } else {
                    customHeaders
                        .resolveImageUrl(url)
                        .then(applyLogo)
                        .catch(() => applyLogo(url));
                }
            } else {
                applyLogo(url);
            }
        }
    }

    /**
     * Pre-warms the next upcoming slide in sequence 200ms after a transition begins,
     * ensuring off-DOM backdrop and logo textures are ready before the next slide switch.
     *
     * @param {number} nextIndex - Next slide index to warm
     * @private
     */
    _scheduleUpcomingPreload(nextIndex) {
        if (this._upcomingPreloadTimerId) {
            clearTimeout(this._upcomingPreloadTimerId);
            this._upcomingPreloadTimerId = null;
        }
        if (this._items.length <= 1 || this._preloadedSlides[nextIndex]) return;

        this._upcomingPreloadTimerId = setTimeout(() => {
            this._upcomingPreloadTimerId = null;
            if (this._container) {
                this._preloadSlide(nextIndex);
            }
        }, 200);
    }

    /**
     * Detaches inactive slides' backdrop <img> nodes from the DOM once crossfade
     * settles, while keeping their decoded Image instances inside `_retainedImages`
     * and `_decodedBackdrops` for instant zero-decode subsequent swaps.
     *
     * @param {number} activeIndex - Currently active slide index to preserve
     * @private
     */
    _detachInactiveBackdrops(activeIndex) {
        if (!this._slideBackdrops) return;
        for (let i = 0; i < this._slideBackdrops.length; i++) {
            if (i === activeIndex) continue;
            const backdrop = this._slideBackdrops[i];
            if (!backdrop) continue;

            const img =
                (this._decodedBackdrops && this._decodedBackdrops[i]) ||
                (typeof backdrop.querySelector === 'function' ? backdrop.querySelector('.hero-backdrop-img') : null);
            if (img && img.parentNode === backdrop && typeof backdrop.removeChild === 'function') {
                backdrop.removeChild(img);
            }
        }
    }

    /**
     * Go to the next item
     */
    next() {
        const nextIndex = (this._currentIndex + 1) % this._items.length;
        this.goTo(nextIndex);
    }

    /**
     * Go to the previous item
     */
    previous() {
        const nextIndex = (this._currentIndex - 1 + this._items.length) % this._items.length;
        this.goTo(nextIndex);
    }

    /**
     * Navigate to a specific item
     */
    goTo(index) {
        if (index === this._currentIndex || !this._container) return;

        if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.goTo');
        log.debug(`Navigating to hero item ${index}`);

        const items = this._slideItems || this._container.querySelectorAll('.hero-item');
        const dots = this._dotItems || this._container.querySelectorAll('.hero-dot');

        if (!items[index] || !dots[index]) return;

        // Cancel any background GPU-warming frame cleanly while preserving the incoming slide's <img>
        this._cancelWarmSlideGpuCache(index);

        const prevIndex = this._currentIndex;
        const prevItem = items[prevIndex];
        const nextItem = items[index];

        // Swap in the pre-decoded <img> for the incoming slide before activating it
        this._attachBackdrop(index);

        // Ensure incoming active slide has its logo attached and loading immediately
        this._attachSlideLogo(index);

        prevItem.classList.remove('active');
        dots[prevIndex].classList.remove('active');

        this._currentIndex = index;

        nextItem.classList.add('active');
        dots[this._currentIndex].classList.add('active');

        // Cancel previous neighbor preload queue
        this._cancelPreloadQueue();

        // Pre-warm the next upcoming slide in sequence after a 200ms settle window
        const nextUpcoming = (index + 1) % this._items.length;
        this._scheduleUpcomingPreload(nextUpcoming);

        // Timestamp the synchronous portion only: everything after this point is
        // timer/rAF work, so a long task attributed to a later mark is deferred
        // paint/compositor cost — not class-toggle cost.
        if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.goTo:classes');

        // Detach inactive backdrop <img> DOM nodes once the 1000ms crossfade
        // completes while keeping their decoded Image references in _retainedImages.
        if (this._hideTimeoutId) clearTimeout(this._hideTimeoutId);
        this._hideTimeoutId = setTimeout(() => {
            this._hideTimeoutId = null;
            if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.goTo:crossfadeSettled');
            this._detachInactiveBackdrops(this._currentIndex);
        }, 1050);

        // Extend any sliding-window preload (>5 slides) / BlurHash fill past crossfade.
        this._scheduleIdlePreload(1200);

        // Restart timer on slide switch without stripping/re-adding .active on the
        // brand-new dot 40ms later, preventing a duplicate indicator width transition.
        if (this._shouldRotate()) {
            this._startAutoScroll({ resetIndicator: false });
        } else {
            this._setRotationPaused(true);
        }

        if (typeof markPerfOperation === 'function') markPerfOperation('HeroCarousel.goTo:deferredScheduled');
    }

    /**
     * Handle item click (Navigate to details)
     * @private
     */
    _onItemClick() {
        const item = this._items[this._currentIndex];
        if (item) {
            router.navigate(`/details/${item.Id}`);
        }
    }

    /**
     * Handle focus — restart auto-scroll and indicator animation
     * so the progress bar stays in sync with the JS timer.
     * @private
     */
    _handleFocus() {
        this._isFocused = true;
        this._focusZone = 'hero';
        this._container.classList.add('hero-focused');

        // Clean up any pending deferred scroll listener
        if (this._scrollFinishHandler) {
            eventBus.off('scroll:finished', this._scrollFinishHandler);
            this._scrollFinishHandler = null;
        }

        if (!this._shouldRotate()) {
            this._updateAutoRotate();
            return;
        }

        // If an active vertical scroll animation is in flight (e.g. smooth scrolling from
        // the first content row up to the hero carousel), defer starting the auto-scroll timer
        // and restarting progress dot animations until the camera lands cleanly.
        if (window.__scrollController && window.__scrollController.isAnimating) {
            this._scrollFinishHandler = () => {
                this._scrollFinishHandler = null;
                this._schedulePostScrollAutoStart();
            };
            eventBus.once('scroll:finished', this._scrollFinishHandler);
        } else {
            // Restart the timer AND resync the progress dot animation immediately if stationary
            this._startAutoScroll();
        }
    }

    /**
     * Handle blur — remove visual focus state AND pause the auto-scroll timer.
     *
     * Stopping the timer here means the carousel does NOT advance while the
     * user is navigating the sidebar or other rows. The dot progress bar
     * freezes in place. When focus returns, _handleFocus restarts everything
     * fresh from index 0 of the timer so the user always sees a full 8-second
     * cycle from whatever slide is currently shown.
    /**
     * Resolves the most suitable BlurHash string for a carousel item.
     * Evaluates backdrop blurhashes first (checking both direct item and
     * parent series hashes), and falls back to primary artwork hashes.
     *
     * @private
     * @param {Object} item - Media item from Jellyfin API
     * @returns {string} BlurHash string or empty string
     */
    _resolveBlurHash(item) {
        if (!item) return '';

        // Check if BlurHash decoding is globally disabled in user preferences (defaults to off on c26)
        const blurhashPref = storage.getItem('litefin:disableBlurhash');
        const isBlurHashDisabled = blurhashPref !== null ? blurhashPref === 'true' : platformInfo.isAncientChrome;
        if (isBlurHashDisabled) return '';

        // Check item backdrop blurhash
        if (item.ImageBlurHashes?.Backdrop) {
            const keys = Object.keys(item.ImageBlurHashes.Backdrop);
            if (keys.length > 0) return item.ImageBlurHashes.Backdrop[keys[0]];
        }

        // Check parent backdrop blurhash (e.g. for series / seasons)
        if (item.ParentImageBlurHashes?.Backdrop) {
            const keys = Object.keys(item.ParentImageBlurHashes.Backdrop);
            if (keys.length > 0) return item.ParentImageBlurHashes.Backdrop[keys[0]];
        }

        // Fall back to item primary blurhash
        if (item.ImageBlurHashes?.Primary) {
            const keys = Object.keys(item.ImageBlurHashes.Primary);
            if (keys.length > 0) return item.ImageBlurHashes.Primary[keys[0]];
        }

        // Fall back to parent primary blurhash
        if (item.ParentImageBlurHashes?.Primary) {
            const keys = Object.keys(item.ParentImageBlurHashes.Primary);
            if (keys.length > 0) return item.ParentImageBlurHashes.Primary[keys[0]];
        }

        return '';
    }

    /**
     * Decodes and renders the ambient BlurHash color fill background for a slide.
     * Extracts low-frequency ambient colors to fill any exposed canvas area
     * behind right-aligned or masked hero backdrop artwork.
     *
     * @private
     * @param {HTMLElement} itemElement - Hero slide container (.hero-item)
     * @param {boolean} [preload=false] - Decode an inactive slide ahead of time
     */
    _decodeBlurhashFill(itemElement, preload = false) {
        if (!itemElement) return;

        // Inactive slides are only decoded from the idle slide preload: a 32x18
        // fill decodes in ~1 ms on Tizen 9, and decoding it ahead of time keeps a
        // switched-to slide from showing black for a second before its colours.
        if (!preload) {
            const activeSlide = this._slideItems ? this._slideItems[this._currentIndex] : null;
            if (activeSlide && itemElement !== activeSlide) return;
            if (itemElement.classList && !itemElement.classList.contains('active')) return;
        }

        // Locate the blurhash fill canvas element within this slide
        const canvas = itemElement.querySelector('.hero-blurhash-fill-canvas');
        if (!canvas || canvas.dataset.decoded === 'true') return;

        const hash = canvas.dataset.blurhash;
        if (!hash) return;

        // Never decode during an active crossfade or scroll transition. Requeue
        // the work on the idle gate instead of burning the transition frame.
        if (
            this._hideTimeoutId ||
            (typeof window !== 'undefined' && window.__scrollController && window.__scrollController.isAnimating)
        ) {
            if (!canvas.dataset.decodeDeferred) {
                canvas.dataset.decodeDeferred = '1';
                idleGate.runWhenIdle(
                    () => {
                        if (canvas.dataset) delete canvas.dataset.decodeDeferred;
                        this._decodeBlurhashFill(itemElement, preload);
                    },
                    600,
                    0
                );
            }
            return;
        }

        // Mark decoding initiated to avoid redundant decode passes
        canvas.dataset.decoded = 'true';

        // Load the BlurHash decoder module asynchronously
        import('../utils/BlurHashDecoder.js')
            .then(({ default: BlurHashDecoder }) => {
                // Decode at low resolution (32x18) for ultra-fast processing and negligible memory.
                // The browser's GPU bilinear texture scaling will stretch this across 4K smoothly.
                const width = 32;
                const height = 18;
                const pixels = BlurHashDecoder.decode(hash, width, height);

                if (pixels && canvas) {
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    const imageData = ctx.createImageData(width, height);
                    imageData.data.set(pixels);
                    ctx.putImageData(imageData, 0, 0);
                    // Kept for the pre-baked fades (see _bakeFill)
                    canvas._fillPixels = { pixels, width, height };
                    if (itemElement.classList && itemElement.classList.contains('hero-item--baked')) {
                        this._bakeFill(itemElement);
                    }

                    // Fade in smoothly once canvas buffer is committed
                    requestAnimationFrame(() => {
                        if (canvas) {
                            canvas.style.opacity = '1';
                        }
                    });
                }
            })
            .catch((err) => {
                log.error('Failed to decode hero carousel blurhash fill', err);
            });
    }

    _handleBlur() {
        this._isFocused = false;
        this._container.classList.remove('hero-focused');

        // Cancel any pending deferred start from a scroll that was in flight
        if (this._scrollFinishHandler) {
            eventBus.off('scroll:finished', this._scrollFinishHandler);
            this._scrollFinishHandler = null;
        }

        // Pause or keep the timer depending on the Auto-Rotate setting
        this._updateAutoRotate();
    }

    /**
     * Where an element sits for the Auto-Rotate setting.
     * @param {Element|null} element - Newly focused element
     * @returns {'hero'|'row'|'other'|null} null when nothing has D-pad focus
     * @private
     */
    _focusZoneOf(element) {
        if (!element || !this._container) return null;
        if (element === this._container || this._container.contains(element)) return 'hero';
        const row = typeof element.closest === 'function' ? element.closest('section.media-row') : null;
        const rows = document.getElementById('home-rows');
        if (row && rows && row === rows.querySelector('section.media-row')) return 'row';
        return 'other';
    }

    /**
     * True when slides should switch by themselves right now
     * (Settings > Home > Hero Carousel > Auto-Rotate).
     * @returns {boolean}
     * @private
     */
    _shouldRotate() {
        const mode = storage.getItem('pref:heroCarouselAutoRotate') || 'hero';
        if (mode === 'never' || this._isVisible === false) return false;
        // Touch and pointer devices have no D-pad focus: keep rotating as before
        if (mode === 'visible' || this._focusZone === null) return true;
        if (mode === 'row') return this._focusZone === 'row';
        if (mode === 'heroOrRow') return this._focusZone === 'hero' || this._focusZone === 'row';
        return this._focusZone === 'hero';
    }

    /**
     * Starts or pauses the timer after focus moved. A start waits for the
     * scroll to settle (see _schedulePostScrollAutoStart); a pause leaves the
     * progress indicator empty instead of filling towards a switch that won't come.
     * @private
     */
    _updateAutoRotate() {
        if (!this._container) return;
        if (!this._shouldRotate()) {
            this._stopAutoScroll();
            this._setRotationPaused(true);
            return;
        }
        if (!this._timer && !this._postScrollAutoStartTimerId) {
            this._schedulePostScrollAutoStart(200);
        }
    }

    /**
     * @param {boolean} paused
     * @private
     */
    _setRotationPaused(paused) {
        if (!this._container || this._container.classList.contains('hero-rotation-paused') === paused) return;
        if (paused) {
            this._container.classList.add('hero-rotation-paused');
        } else {
            this._container.classList.remove('hero-rotation-paused');
        }
    }
}

export default HeroCarousel;
