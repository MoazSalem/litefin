import { lazyLoader } from '../utils/LazyLoader.js';
import { focusManager } from '../ui/FocusManager.js';
import { eventBus } from '../core/EventBus.js';
import { storage } from '../utils/StorageService.js';
import { scrollController } from '../ui/ScrollController.js';
import { mouseRowScroller } from '../ui/MouseRowScroller.js';
import { markPerfOperation } from '../utils/PerfMarker.js';

// Register --focused-index as non-inheriting so updating it on .row-items-track
// does not restyle all descendant card elements on every D-pad focus move.
// Registered via JS rather than CSS @property to avoid a Chromium 85 Blink crash
// when CssPruner mutates stylesheets containing CSSPropertyRule.
if (typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function') {
    try {
        CSS.registerProperty({
            name: '--focused-index',
            syntax: '*',
            inherits: false
        });
    } catch (_) {
        // Ignore if already registered (e.g. HMR reload)
    }
}

export class VirtualCardRow {
    /**
     * @param {HTMLElement} trackContainer - The `.row-items-track` wrapper element
     * @param {Array} items - Array of data items to render
     * @param {Object} options - Configuration for rendering options
     * @param {number} [options.visibleCount=10] - Number of items to render simultaneously in the sliding window
     * @param {number|null} [options.initialWindow=null] - If set, ALL items up to this count are rendered eagerly
     *   on construction so the row is fully ready before the user scrolls to it.
     *   After the first interactive navigation, _updateWindow trims back to the normal sliding window.
     *   Pass `items.length` to pre-render everything.
     * @param {boolean} [options.isLandscape=false] - If items use the landscape (wider) layout
     * @param {Function} options.renderCard - Callback returning HTML string for an item
     */
    constructor(trackContainer, items, options = {}) {
        this.track = trackContainer;
        this.items = items;

        this.visibleCount = options.visibleCount || 10;

        // Optional: pre-render a larger initial window to avoid on-demand DOM creation
        // lag when the user first scrolls into this row. Resets to the normal sliding
        // window on the first interactive _updateWindow call.
        this._initialWindow = options.initialWindow != null ? options.initialWindow : null;
        this._initialRenderDone = false; // Tracks whether the eager boot render has fired
        this.isLandscape = options.isLandscape || false;
        this.cardType = options.cardType || 'poster';
        this.hideLabels = options.hideLabels || false;
        this.focusSectionId = options.focusSectionId;
        this.renderCard = options.renderCard;

        // Static CSS measurements from home.css
        // Landscape width: 400px, Portrait width: 240px, Margin-right: 24px
        // Modern / Modern Posters: 212px poster / 396px landscape / 223px square (26px margin)
        // Modern Cards (Expanded): 396px widescreen / 223px square (26px margin)
        // Expanding Posters: 175.5px poster -> 468px expanded (31px margin)
        const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows');
        const isModern = mediaLayout === 'modern';
        const isExpanded = mediaLayout === 'expanded';
        const isModernPosters = mediaLayout === 'modern-posters';
        const isExpanding = mediaLayout === 'expanding';
        this.isModern = isModern;
        this.isExpanded = isExpanded;
        this.isModernPosters = isModernPosters;
        this.isExpanding = isExpanding;

        // Determine user-configured scale multiplier based on active layout
        const scale = isExpanded
            ? parseFloat(storage.getItem('pref:expandedCardSizeScale')) || 1.2
            : isModernPosters
              ? parseFloat(storage.getItem('pref:modernPostersCardSizeScale')) || 1.2
              : isModern
                ? parseFloat(storage.getItem('pref:modernCardSizeScale')) || 1.2
                : isExpanding
                  ? parseFloat(storage.getItem('pref:expandingCardSizeScale')) || 1.0
                  : parseFloat(storage.getItem('pref:classicCardSizeScale')) || 1.0;

        // ---------------------------------------------------------------------
        // Persistent Scale Metrics
        // ---------------------------------------------------------------------
        // Persist resolved scale factor and multiplier directly on the instance.
        // This ensures runtime window updates can calculate physical card pixel
        // dimensions dynamically without repetitive storage or parsing overhead.
        // ---------------------------------------------------------------------
        this.scale = scale;
        this.modernMultiplier = scale;

        // =====================================================================
        // Portrait Mobile & Scaled Viewport Track Padding
        // =====================================================================
        // In portrait mode (phones & vertical tablets), side padding is reduced
        // from 60px to 20px so that horizontal card rows align seamlessly with
        // page typography, rich metadata, and content card margins above.
        // =====================================================================
        const isPortrait =
            document.documentElement.hasAttribute('data-litefin-portrait') ||
            document.documentElement.hasAttribute('data-litefin-scaled') ||
            window.innerHeight > window.innerWidth;
        const defaultSidePadding = isPortrait ? 20 : 60;

        if (isExpanded) {
            this.modernMultiplier = scale;

            // =================================================================
            // Modern Cards (Expanded): Uniform 16:9 Widescreen Cards (396px base)
            // =================================================================
            if (
                this.cardType === 'square' ||
                this.cardType === 'artist' ||
                (isExpanded && this.cardType === 'person')
            ) {
                this.itemWidth = Math.round(223 * scale);
            } else {
                this.itemWidth = Math.round(396 * scale);
            }
            this.itemMargin = Math.round(26 * scale);
            this.sidePadding = defaultSidePadding;

            // Inject CSS custom properties on the track container
            this.track.style.setProperty('--card-width', `${Math.round(396 * scale)}px`);
            this.track.style.setProperty('--card-height', `${Math.round(222.75 * scale)}px`);
            this.track.style.setProperty('--card-margin', `${this.itemMargin}px`);
            this.track.style.setProperty('--card-expanded-width', `${Math.round(396 * scale)}px`);
            this.track.style.setProperty('--card-square-width', `${Math.round(223 * scale)}px`);
            this.track.style.setProperty('--card-expansion', '0px');
        } else if (isModern || isModernPosters) {
            // =================================================================
            // Modern & Modern Posters Layout (Ultra-Lightweight Static Cards)
            // =================================================================
            // - Modern: Portrait posters for movie/series, 16:9 landscape cards
            //   for next up/continue watching/my media, squares for music/artists.
            // - Modern Posters: Portrait posters everywhere except my media & square.
            // =================================================================
            if (this.cardType === 'square' || this.cardType === 'artist') {
                this.itemWidth = Math.round(223 * scale);
                this.itemMargin = Math.round(26 * scale);
            } else if (this.isLandscape) {
                this.itemWidth = Math.round(396 * scale);
                this.itemMargin = Math.round(26 * scale);
            } else {
                this.itemWidth = Math.round(212 * scale);
                this.itemMargin = Math.round(26 * scale);
            }
            this.sidePadding = defaultSidePadding;

            // Inject CSS custom properties on the track container
            this.track.style.setProperty('--card-width', `${Math.round(212 * scale)}px`);
            this.track.style.setProperty('--card-height', `${Math.round(318 * scale)}px`);
            this.track.style.setProperty('--card-margin', `${this.itemMargin}px`);
            this.track.style.setProperty('--card-expanded-width', `${Math.round(396 * scale)}px`);
            this.track.style.setProperty('--card-landscape-width', `${Math.round(396 * scale)}px`);
            this.track.style.setProperty('--card-landscape-height', `${Math.round(222.75 * scale)}px`);
            this.track.style.setProperty('--card-square-width', `${Math.round(223 * scale)}px`);
            this.track.style.setProperty('--card-square-height', `${Math.round(223 * scale)}px`);
            this.track.style.setProperty('--card-expansion', '0px');
        } else if (isExpanding) {
            // =================================================================
            // Expanding Posters Mode (Dynamic Focus Expansion & Shifting)
            // =================================================================
            this.modernMultiplier = scale;

            // Target Height: 468px * 56.25% (16:9) = 263.25px (* scale)
            if (this.isLandscape) {
                this.itemWidth = Math.round(468 * scale);
            } else if (this.cardType === 'square' || this.cardType === 'artist') {
                this.itemWidth = Math.round(264 * scale); // 264px height
            } else {
                this.itemWidth = Math.round(175.5 * scale); // 175.5px * 150% = 263.25px height
            }
            this.itemMargin = Math.round(31 * scale);
            this.sidePadding = defaultSidePadding;

            // Inject CSS custom properties on the track container to update card styles dynamically
            this.track.style.setProperty('--card-width', `${Math.round(175.5 * scale)}px`);
            this.track.style.setProperty('--card-height', `${Math.round(263.25 * scale)}px`);
            this.track.style.setProperty('--card-margin', `${this.itemMargin}px`);
            this.track.style.setProperty('--card-expanded-width', `${Math.round(468 * scale)}px`);
            this.track.style.setProperty('--card-square-width', `${Math.round(264 * scale)}px`);
            this.track.style.setProperty('--card-expansion', `${Math.round(292.5 * scale)}px`);
        } else {
            this.itemWidth = Math.round((this.isLandscape ? 400 : 240) * scale);
            this.itemMargin = Math.round(24 * scale);
            this.sidePadding = defaultSidePadding;
        }

        this.totalItemWidth = this.itemWidth + this.itemMargin;

        this.totalItems = this.items.length;

        // Set the total width of the track to simulate all items existing
        // Add sidePadding on left and right from layout.css
        const totalWidth = this.totalItems * this.totalItemWidth + this.sidePadding * 2;
        this.track.style.width = `${totalWidth}px`;
        // Ensure track is relative for absolute positioned children
        this.track.style.position = 'relative';
        this.track.style.display = 'block'; // Inline-flex breaks absolute positioning inside
        this.track.innerHTML = '';

        // Link the instance to the DOM element so ScrollController can access computationally
        // derived layout values instead of forcing synchronous layout flushes.
        this.track.__virtualRow = this;

        // Expanding: Handle Poster-to-Landscape Expansion logic
        // Declare callbacks at method scope so global and native focus event listeners can invoke them
        let loadExpansionThumb;
        let handleFocus;
        if (isExpanding) {
            // Add a buffer for the expanded card width (375px) so the track doesn't clip.
            // Symmetrical spacing keeps the row scroll boundaries aligned cleanly.
            const expansion =
                this.isLandscape || this.cardType === 'square' || this.cardType === 'artist'
                    ? 0
                    : 375 * (this.modernMultiplier || 1.0);
            this.track.style.width = `${totalWidth + expansion}px`;

            /**
             * Helper function to lazy-load the expansion thumb image (the backdrop).
             * Prepares the image tags and triggers the CSS transition classes once loaded.
             *
             * @param {HTMLElement} card - The .media-card element that is expanding.
             */
            loadExpansionThumb = (card) => {
                // Safely grab references to the lazy backdrop layer inside the card structure.
                const thumb = card.querySelector('.thumb-layer');
                const thumbSrc = thumb ? thumb.getAttribute('data-thumb-src') : null;

                // If a valid image element and source exists:
                if (thumb && thumbSrc) {
                    if (!thumb.getAttribute('src')) {
                        // Set src to kick off the browser's asynchronous download.
                        thumb.setAttribute('src', thumbSrc);

                        // On successful download, mark the card and image layers as ready.
                        // This triggers the CSS-driven transitions (e.g. thumb fades in).
                        thumb.onload = () => {
                            thumb.classList.add('loaded');
                            card.classList.add('expansion-ready');
                        };

                        // Graceful degradation in case of network drops or bad URLs.
                        thumb.onerror = () => {
                            thumb.classList.add('load-failed');
                            card.classList.remove('expansion-ready');
                        };
                    }

                    // If the browser already resolved or cached the asset synchronously:
                    if (thumb.complete && thumb.naturalWidth > 0) {
                        thumb.classList.add('loaded');
                        card.classList.add('expansion-ready');
                    }
                } else if (!thumb) {
                    // ---------------------------------------------------------
                    // GRADIENT FALLBACK EXPANSION DISPATCHER
                    // ---------------------------------------------------------
                    // If this card does not have an image layer (meaning it is
                    // using the premium gradient fallback with initials), it
                    // has no assets to lazy-fetch! We immediately mark it as
                    // 'expansion-ready' so the expand transforms and inside
                    // metadata overlays can fade in on focus/hover.
                    // ---------------------------------------------------------
                    card.classList.add('expansion-ready');
                }
            };

            /**
             * Focus entrypoint for focus-bound layout shifting.
             * Triggered when the card receives focus (via remote D-pad or mouse action).
             *
             * @param {HTMLElement} element - The target focused element or sub-component.
             */
            handleFocus = (element) => {
                // Find the closest media-card ancestor within this row
                const card = element.closest('.media-card');

                // Ensure the card exists and belongs strictly to this row track
                if (card && this.track.contains(card)) {
                    // Extract the mathematical virtual index from the dataset
                    const index = parseInt(card.dataset.virtualIndex);

                    // Shift sibling cards relative to this card's expansion state.
                    // Marks expanding index inside the CSS custom property.
                    const isCardExpanding = card.classList.contains('has-expansion');

                    // Apply focused index to track custom properties for modern styling layout shifts
                    if (isCardExpanding) {
                        this.track.style.setProperty('--focused-index', index);
                    } else {
                        this.track.style.setProperty('--focused-index', -1);
                    }

                    // Trigger asynchronous image preloading for the expanding backdrop
                    loadExpansionThumb(card);

                    // =========================================================
                    // 🚀 ACTIVE SLIDING WINDOW BACKDROP PRELOADING
                    // =========================================================
                    // To keep navigation feeling lightning fast and premium ,
                    // we pre-fetch the next card's backdrop while focused on card N.
                    // This creates a 1-item ahead sliding buffer, so the subsequent
                    // expansion backdrop is completely ready before focus lands on it.
                    // =========================================================
                    const nextCard = this.domNodes.get(index + 1);

                    // If the next card is rendered and in the DOM, preload its asset
                    if (nextCard) {
                        loadExpansionThumb(nextCard);
                    }
                }
            };

            // Mouseover hover listener for expanding posters
            this.track.addEventListener('mouseover', (e) => {
                const card = e.target.closest('.media-card');
                if (card && this.track.contains(card)) {
                    loadExpansionThumb(card);
                }
            });

            // Focusout listener to reset sibling translation shifts
            this.track.addEventListener('focusout', (e) => {
                if (!e.relatedTarget || !this.track.contains(e.relatedTarget)) {
                    if (this.track.style.getPropertyValue('--focused-index') !== '-1') {
                        this.track.style.setProperty('--focused-index', -1);
                    }
                }
            });
        }

        // =========================================================================
        // GLOBAL FOCUS LISTENER FOR VIRTUAL CARD ROW WINDOW SYNC
        // =========================================================================
        // Listens for global focus changes from FocusManager (native focus disabled on Tizen).
        // When any card within this row track receives focus (via remote D-pad,
        // pointer activation, or back-navigation focus restoration), we ensure
        // internal index tracking is aligned and the sliding window renders
        // the target card plus a healthy forward buffer of subsequent items.
        // =========================================================================
        this._focusUnsubscribe = eventBus.on('focus:changed', (element) => {
            // Guard: Automatically clean up subscription if this track is no longer attached to DOM
            if (!document.contains(this.track)) {
                if (typeof this._focusUnsubscribe === 'function') {
                    this._focusUnsubscribe();
                    this._focusUnsubscribe = null;
                }
                return;
            }

            // Verify the focused element belongs strictly to this row track
            if (this.track.contains(element)) {
                const card = element.closest('.media-card');
                if (card) {
                    const index = parseInt(card.getAttribute('data-virtual-index') || card.dataset.virtualIndex, 10);
                    if (!isNaN(index)) {
                        this.currentIndex = index;
                        this._ensureWindow(this.currentIndex);
                    }
                }

                // If running expanding poster layout, trigger expansion styling and asset loading
                if (isExpanding && typeof handleFocus === 'function') {
                    handleFocus(element);
                }
            } else if (isExpanding) {
                // Focus left this row — reset expansion state, but only if
                // it was active (avoid redundant CSS property write + recalc)
                if (this.track.style.getPropertyValue('--focused-index') !== '-1') {
                    this.track.style.setProperty('--focused-index', -1);
                }
            }
        });

        // Native focusin listener for mouse or direct browser focus events
        this.track.addEventListener('focusin', (e) => {
            const card = e.target.closest('.media-card');
            if (card && this.track.contains(card)) {
                const index = parseInt(card.getAttribute('data-virtual-index') || card.dataset.virtualIndex, 10);
                if (!isNaN(index)) {
                    this.currentIndex = index;
                    this._ensureWindow(this.currentIndex);
                }
                if (isExpanding && typeof handleFocus === 'function') {
                    handleFocus(e.target);
                }
            }
        });
        if (isExpanding) {
            this.track.addEventListener('mousedown', (e) => {
                if (e.button === 0 && typeof handleFocus === 'function') {
                    handleFocus(e.target);
                }
            });
        }

        // Inject a hidden dummy element to natively expand the track's height.
        // Since absolute children collapse the parent, this static element prevents
        // the 3px height bug without needing hardcoded pixel guessing.
        // We use a zero-width block to avoid interfering with horizontal (RTL) layout.
        if (this.totalItems > 0) {
            const dummyDiv = document.createElement('div');
            dummyDiv.style.width = '0';
            dummyDiv.style.height = 'auto';
            dummyDiv.style.display = 'block';
            dummyDiv.style.position = 'static';
            dummyDiv.style.visibility = 'hidden';
            dummyDiv.style.pointerEvents = 'none';
            dummyDiv.style.overflow = 'visible';

            const dummyContent = document.createElement('div');
            dummyContent.style.width = `${this.itemWidth}px`;
            dummyContent.style.display = 'block';

            if (!isModern && !isExpanded && !isModernPosters && !isExpanding) {
                // =============================================================
                // Classic Layout: Restored Native Dimensions & Dummy Metrics
                // =============================================================
                // Fully separate Classic calculations with authentic values.
                // 3px transparent border, 12px 4px 0 4px info padding,
                // and font-scaled line-box expansion for title and subtitle.
                // =============================================================
                dummyContent.style.border = '3px solid transparent';

                // Emulate .card-image
                const imageRatioDiv = document.createElement('div');
                imageRatioDiv.style.width = '100%';
                imageRatioDiv.style.height = '0';
                imageRatioDiv.style.paddingBottom = this.isLandscape
                    ? '56.25%'
                    : this.cardType === 'square' || this.cardType === 'artist'
                      ? '100%'
                      : '150%';
                imageRatioDiv.style.border = '3px solid transparent';
                dummyContent.appendChild(imageRatioDiv);

                // Emulate .card-info
                if (!this.hideLabels) {
                    const infoDiv = document.createElement('div');
                    infoDiv.style.padding = '12px 4px 0 4px';
                    // font-size with CSS custom property ensures line-box height scales correctly
                    infoDiv.innerHTML = `<div style="font-size: calc(1.2rem * var(--card-title-font-scale, 1)); font-weight: 600; line-height: 1.35; margin: 0;">&nbsp;</div><div style="font-size: calc(1rem * var(--card-title-font-scale, 1)); line-height: 1.35; margin-top: 6px;">&nbsp;</div>`;
                    dummyContent.appendChild(infoDiv);
                }
            } else {
                // =============================================================
                // Modern, Expanded, Modern Posters & Expanding Dummy
                // =============================================================
                dummyContent.style.border = '4px solid transparent';

                // Emulate .card-image
                const imageRatioDiv = document.createElement('div');
                imageRatioDiv.style.width = '100%';
                imageRatioDiv.style.height = '0';
                let padding = '150%'; // Classic & Modern Portrait Poster (2:3)
                if (
                    this.cardType === 'square' ||
                    this.cardType === 'artist' ||
                    ((isExpanded || isModernPosters) && this.cardType === 'person')
                ) {
                    // Square / Artist / Person icon: 1:1 aspect ratio
                    padding = '100%';
                } else if (this.isLandscape || isExpanded) {
                    // Landscape or Expanded Poster: 16:9 widescreen
                    padding = '56.25%';
                }
                imageRatioDiv.style.paddingBottom = padding;
                imageRatioDiv.style.border = '4px solid transparent';
                dummyContent.appendChild(imageRatioDiv);

                // Emulate .card-info
                // Only Expanding mode puts labels inside the card without external dummy height
                const isIntegratedExpanding =
                    isExpanding && (this.isLandscape || this.cardType === 'square' || this.cardType === 'artist');
                const isPortraitExpanding =
                    isExpanding && !this.isLandscape && this.cardType !== 'square' && this.cardType !== 'artist';

                if (!this.hideLabels && !isIntegratedExpanding && !isPortraitExpanding) {
                    const infoDiv = document.createElement('div');
                    infoDiv.style.padding = '14px 4px 0 4px';
                    infoDiv.innerHTML = `<div style="font-size: calc(1.4rem * var(--card-title-font-scale, 1)); font-weight: 700; line-height: 1.2; margin: 0;">&nbsp;</div><div style="font-size: calc(1.15rem * var(--card-title-font-scale, 1)); font-weight: 500; line-height: 1.2; margin-top: 4px;">&nbsp;</div>`;
                    dummyContent.appendChild(infoDiv);
                }
            }

            dummyDiv.appendChild(dummyContent);
            this.track.appendChild(dummyDiv);
        }

        this.bufferZone = Math.floor(this.visibleCount / 2);
        // Extra cards rendered on both sides of the sliding window. With this margin
        // most D-pad hops find their cards already in the DOM, so the window only
        // shifts every few hops, and that shift runs after the frame that starts the
        // motion instead of inside the key handler (see _ensureWindow).
        this._windowPad = Math.max(1, Math.floor(this.bufferZone / 2));
        this._windowTimer = null;
        this._windowFrame = null;

        // -------------------------------------------------------------
        // Initialize focused index.
        // -------------------------------------------------------------
        this.currentIndex = options.currentIndex !== undefined ? options.currentIndex : 0;

        this.domNodes = new Map(); // Maps index -> HTMLElement

        /**
         * Last window range materialized in the DOM ({ start, end }).
         * Used to short-circuit _updateWindow() when the sliding window has not
         * actually moved — the diff loops and child-order sort are pure overhead
         * when the focused card stays inside the same rendered range.
         * @type {{start: number, end: number}|null}
         */
        this._renderedRange = null;

        if (this._initialWindow != null && this.currentIndex === 0) {
            this._isBootRender = true;
        }
        this._updateWindow(this.currentIndex);

        // -------------------------------------------------------------
        // Align scroll position instantly to center on initial focused index
        // -------------------------------------------------------------
        if (this.currentIndex > 0) {
            const isRtl = document.documentElement.dir === 'rtl';
            const elementPos = this.getItemPosition(this.currentIndex);
            const canExpand =
                isExpanding && !this.isLandscape && this.cardType !== 'square' && this.cardType !== 'artist';
            const elementWidth = canExpand ? Math.round(600 * (this.modernMultiplier || 1.0)) : this.itemWidth;

            const containerWidth = this.track.parentElement ? this.track.parentElement.clientWidth : window.innerWidth;
            const targetScroll = elementPos - containerWidth / 2 + elementWidth / 2;
            const maxScroll = Math.max(0, this.getTrackWidth() - containerWidth);
            const finalScrollLeft = Math.max(0, Math.min(targetScroll, maxScroll));

            // =================================================================
            // SCROLL RESTORATION: Check active horizontal scroll mode
            // =================================================================
            /*
             * Active horizontal scroll animation mode resolution.
             * In native mode, native container scrollLeft owns position (Smooth).
             * In GPU mode, hardware CSS translate3d owns position on .row-items-track.
             * Defaults to 'native' (Smooth) across all targets.
             */
            const horizontalScrollMode = scrollController.getHorizontalScrollMode();

            if (horizontalScrollMode === 'native') {
                requestAnimationFrame(() => {
                    if (this.track.parentElement) {
                        this.track.parentElement.scrollLeft = isRtl ? -finalScrollLeft : finalScrollLeft;
                    }
                });
                // Skip track transform restore below — native scroll owns geometry on touch scrollers
            } else {
                if (this.track.parentElement && this.track.parentElement.scrollLeft !== 0) {
                    this.track.parentElement.scrollLeft = 0;
                }
                this.track.style.transition = 'none';
                this.track.style.webkitTransition = 'none';

                const transformValue = isRtl
                    ? `translate3d(${finalScrollLeft}px, 0, 0)`
                    : `translate3d(-${finalScrollLeft}px, 0, 0)`;

                this.track.style.webkitTransform = transformValue;
                this.track.style.transform = transformValue;

                requestAnimationFrame(() => {
                    this.track.style.webkitTransition = '';
                    this.track.style.transition = '';
                });
            }
        }

        // =================================================================
        // STARTUP BACKDROP CACHING (Expanding Posters Mode)
        // =================================================================
        if (isExpanding) {
            const firstCard = this.domNodes.get(0);
            if (firstCard) {
                loadExpansionThumb(firstCard);
            }

            const secondCard = this.domNodes.get(1);
            if (secondCard) {
                loadExpansionThumb(secondCard);
            }
        }

        // ---------------------------------------------------------------------
        // Interactive Scroll Navigation Arrows
        // ---------------------------------------------------------------------
        // Render left/right scroll arrow controls across all platforms
        // whenever the row contains more cards than fit within the initial view.
        // These arrow buttons are styled with opacity: 0 and tabindex="-1" so they
        // remain completely unobtrusive for remote D-pad navigation, but smoothly
        // reveal whenever a user moves or hovers a mouse/pointer over the row.
        // ---------------------------------------------------------------------
        if (this.totalItems > 4) {
            this._injectScrollArrows();
        }
    }

    /**
     * Injects left/right navigation arrows for pointer and mouse interaction.
     */
    _injectScrollArrows() {
        const sectionEl = this.track.parentElement?.parentElement;
        if (!sectionEl) return;

        // Prevent duplicate injection
        if (sectionEl.querySelector('.row-scroll-arrows')) return;

        sectionEl.style.position = 'relative';

        const arrowContainer = document.createElement('div');
        arrowContainer.className = 'row-scroll-arrows';

        const leftBtn = document.createElement('button');
        leftBtn.className = 'scroll-arrow left-arrow';
        leftBtn.setAttribute('aria-label', 'Scroll left');
        leftBtn.setAttribute('tabindex', '-1');
        leftBtn.innerHTML =
            '<svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M15.41 16.59L10.83 12l4.58-4.59L14 6l-6 6 6 6 1.41-1.41z"/></svg>';

        const rightBtn = document.createElement('button');
        rightBtn.className = 'scroll-arrow right-arrow';
        rightBtn.setAttribute('aria-label', 'Scroll right');
        rightBtn.setAttribute('tabindex', '-1');
        rightBtn.innerHTML =
            '<svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z"/></svg>';

        arrowContainer.appendChild(leftBtn);
        arrowContainer.appendChild(rightBtn);

        // Page size: roughly half the visible row width per click
        const pageSize = Math.max(1, Math.floor(this.visibleCount / 1.5));

        leftBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._scrollFromArrow(-pageSize);
        });

        rightBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._scrollFromArrow(pageSize);
        });

        sectionEl.appendChild(arrowContainer);
    }

    /**
     * ========================================================================
     * Scroll-Arrow Page Scroll
     * ========================================================================
     * Scrolls the row by `deltaIndex` cards without touching focus. The
     * position writer depends on the active horizontal scroll mode:
     *
     * - 'native'/'instant' (Web, Desktop, TVs): the container's scrollLeft
     *   owns position. Writing a CSS transform here STACKS with the live
     *   scrollLeft and produced badly offset, janky jumps. Instead we hand
     *   the target to MouseRowScroller.scrollRowTo() which animates
     *   scrollLeft smoothly with easeOutQuad and keeps the virtual window
     *   synchronized frame-by-frame.
     *
     * - 'gpu' (Android): the track transform owns position; write translate3d
     *   directly (CSS transition provides the easing).
     *
     * @param {number} deltaIndex - Signed number of cards to advance (RTL-aware)
     * @private
     */
    _scrollFromArrow(deltaIndex) {
        const rowItems = this.track.parentElement;
        if (!rowItems) return;

        const clamped = Math.max(0, Math.min(this.totalItems - 1, this.currentIndex + deltaIndex));

        // -----------------------------------------------------------------
        // Centering geometry — mirrors ScrollController / settle math exactly
        // -----------------------------------------------------------------
        const elementPos = this.getItemPosition(clamped);

        // Expanding layouts must center on the EXPANDED card width so the
        // target card's boundaries never clip at the viewport edge
        const isExpanding = document.documentElement.getAttribute('data-layout-media-rows') === 'expanding';
        const canExpand = isExpanding && !this.isLandscape && this.cardType !== 'square' && this.cardType !== 'artist';
        const elementWidth = canExpand ? Math.round(600 * (this.modernMultiplier || 1.0)) : this.itemWidth;

        const containerWidth = rowItems.clientWidth;
        const maxScroll = Math.max(0, this.getTrackWidth() - containerWidth);
        const targetScroll = Math.max(0, Math.min(elementPos - containerWidth / 2 + elementWidth / 2, maxScroll));

        // Update virtual window so the target cards are rendered before moving
        this.currentIndex = clamped;
        this._updateWindow(clamped);

        const scrollMode = scrollController.getHorizontalScrollMode();
        if (scrollMode === 'camera') {
            scrollController.glideTrackTo(this.track, targetScroll);
        } else if (scrollMode === 'gpu') {
            // GPU mode: transform owns position — same writer ScrollController uses
            const isRtl = document.documentElement.dir === 'rtl';
            const transformValue = isRtl
                ? `translate3d(${targetScroll}px, 0, 0)`
                : `translate3d(-${targetScroll}px, 0, 0)`;
            this.track.style.webkitTransform = transformValue;
            this.track.style.transform = transformValue;
        } else {
            // Native mode: animate scrollLeft via the shared smooth scroller
            mouseRowScroller.scrollRowTo(rowItems, targetScroll);
        }
    }

    /**
     * Whether every card that can be on screen around `index` (plus the next card
     * each way) is already in the DOM.
     * @param {number} index
     * @returns {boolean}
     * @private
     */
    _windowCovers(index) {
        if (this.totalItems <= this.visibleCount) return this.domNodes.size >= this.totalItems;
        const from = Math.max(0, index - this.bufferZone);
        const to = Math.min(this.totalItems - 1, index + this.bufferZone + 1);
        for (let i = from; i <= to; i++) {
            if (!this.domNodes.has(i)) return false;
        }
        return true;
    }

    /**
     * Key-path window maintenance. Does nothing while the cards around the focus
     * are rendered; when the NEXT hop would run short, the window shift is queued
     * for right after the coming frame (so the frame that starts the move stays
     * light); only a missing target card forces an immediate shift.
     * @param {number} index
     * @private
     */
    _ensureWindow(index) {
        if (!this.domNodes.has(index) || !this._windowCovers(index)) {
            this._cancelScheduledWindow();
            this._updateWindow(index);
            return;
        }
        if (!this._windowCovers(index - 1) || !this._windowCovers(index + 1)) {
            this._scheduleWindowUpdate();
        }
    }

    /** @private */
    _scheduleWindowUpdate() {
        if (this._windowFrame || this._windowTimer) return;
        const run = () => {
            this._windowTimer = null;
            if (this.track && this.track.isConnected) this._updateWindow(this.currentIndex);
        };
        if (typeof requestAnimationFrame !== 'function') {
            this._windowTimer = setTimeout(run, 0);
            return;
        }
        // rAF runs at the start of the next frame; the task after it runs once that
        // frame (with the new glide) has been handed to the compositor.
        this._windowFrame = requestAnimationFrame(() => {
            this._windowFrame = null;
            this._windowTimer = setTimeout(run, 0);
        });
    }

    /** @private */
    _cancelScheduledWindow() {
        if (this._windowFrame) {
            cancelAnimationFrame(this._windowFrame);
            this._windowFrame = null;
        }
        if (this._windowTimer) {
            clearTimeout(this._windowTimer);
            this._windowTimer = null;
        }
    }

    /**
     * Determines which items should be in the DOM and updates it
     * @param {number} centerIndex
     */
    _updateWindow(centerIndex) {
        if (this.totalItems === 0) return;

        // ── Boot-render path ────────────────────────────────────────────────
        // On the very first call (triggered by the constructor), if initialWindow
        // was requested we build the full initial set of DOM nodes in one pass.
        // All subsequent calls fall through to the normal sliding-window logic.
        if (this._isBootRender) {
            this._isBootRender = false; // Never repeat the boot path
            if (typeof markPerfOperation === 'function') markPerfOperation('VirtualCardRow._updateWindow');
            const bootEnd = Math.min(this.totalItems - 1, this._initialWindow - 1);

            // Build [0 .. bootEnd] — unconditionally, no size checks needed
            const start = 0;
            const end = bootEnd;

            for (let i = start; i <= end; i++) {
                if (!this.domNodes.has(i)) {
                    // -----------------------------------------------------------------
                    // Safely extract HTML representation from renderCard
                    // Handles potential null/undefined returns gracefully in legacy engines
                    // -----------------------------------------------------------------
                    const tempDiv = document.createElement('div');
                    const cardHtml = this.renderCard(this.items[i]);
                    tempDiv.innerHTML = (cardHtml || '').trim();
                    const cardNode = tempDiv.firstElementChild;
                    if (cardNode) {
                        const leftPos = this.sidePadding + i * this.totalItemWidth;
                        cardNode.style.position = 'absolute';
                        const isRtl = document.documentElement.dir === 'rtl';
                        if (isRtl) {
                            cardNode.style.right = `${leftPos}px`;
                        } else {
                            cardNode.style.left = `${leftPos}px`;
                        }
                        cardNode.style.top = '0';
                        // -----------------------------------------------------------------
                        // Explicit Dimensional Calculation & Legacy Coordinate Synchronization
                        // -----------------------------------------------------------------
                        // On legacy and ultra-legacy engines (Chromium < 49 / Tizen 2-3 / webOS 1-3),
                        // runtime CSS custom properties applied via track style.setProperty do not
                        // resolve on element selectors. Setting explicit inline dimensions guarantees
                        // that every card matches this.totalItemWidth mathematically, eliminating
                        // empty spacing gaps between items across all layouts.
                        // -----------------------------------------------------------------
                        if (!this.isExpanding) {
                            let cardWidth = this.itemWidth;
                            if (cardNode.classList.contains('landscape') && !this.isLandscape) {
                                const baseW = this.isModern || this.isExpanded || this.isModernPosters ? 396 : 400;
                                cardWidth = Math.round(baseW * (this.modernMultiplier || this.scale || 1.0));
                            } else if (
                                cardNode.classList.contains('square') &&
                                this.cardType !== 'square' &&
                                this.cardType !== 'artist'
                            ) {
                                cardWidth = Math.round(223 * (this.modernMultiplier || this.scale || 1.0));
                            }
                            cardNode.style.width = `${cardWidth}px`;
                            cardNode.style.marginLeft = '0px';
                            cardNode.style.marginRight = `${this.itemMargin}px`;

                            // -----------------------------------------------------------------
                            // Card Image Surface Height Normalization
                            // -----------------------------------------------------------------
                            // Ensure the card image container's physical height matches the target
                            // aspect ratio (16:9 for landscape, 2:3 for portrait, 1:1 for square)
                            // scaled by user preferences, preventing stretched or squished posters.
                            // -----------------------------------------------------------------
                            const cardImage = cardNode.querySelector('.card-image');
                            if (cardImage && (this.isModern || this.isExpanded || this.isModernPosters)) {
                                let imageHeight;
                                if (
                                    cardNode.classList.contains('landscape') ||
                                    (this.isLandscape && !cardNode.classList.contains('square'))
                                ) {
                                    imageHeight = Math.round(222.75 * (this.modernMultiplier || this.scale || 1.0));
                                } else if (
                                    cardNode.classList.contains('square') ||
                                    this.cardType === 'square' ||
                                    this.cardType === 'artist'
                                ) {
                                    imageHeight = Math.round(223 * (this.modernMultiplier || this.scale || 1.0));
                                } else {
                                    imageHeight = Math.round(318 * (this.modernMultiplier || this.scale || 1.0));
                                }
                                cardImage.style.setProperty('height', `${imageHeight}px`, 'important');
                            }
                        } else {
                            // In expanding poster mode, reset horizontal margin to align with coordinates
                            cardNode.style.marginLeft = '0px';
                        }
                        cardNode.dataset.virtualIndex = i;
                        cardNode.setAttribute('data-virtual-index', i);
                        this.track.appendChild(cardNode);
                        this.domNodes.set(i, cardNode);

                        // Eager image load — same as the normal window path
                        const img = cardNode.querySelector('img.lazy');
                        if (img) {
                            lazyLoader.forceLoad(img);
                        }
                    }
                }
            }

            // Invalidate FocusManager spatial cache so freshly added nodes are seen
            if (this.focusSectionId) {
                focusManager.invalidateCache(this.focusSectionId);
            }

            // Boot render is complete. Normal _updateWindow calls will trim the window
            // back to visibleCount as the user navigates, which is exactly what we want.
            return;
        }
        // ── End boot-render path ────────────────────────────────────────────

        let start, end;

        if (this.totalItems <= this.visibleCount) {
            // If the row is small enough to fit within the visible bounds entirely,
            // just render everything simultaneously so bounds clipping is never an issue.
            start = 0;
            end = this.totalItems - 1;
        } else {
            // Compute sliding window boundaries
            // We maintain a backward buffer behind centerIndex to avoid eviction flicker
            // when navigating left, and a full visibleCount forward buffer ahead of centerIndex
            // so the entire viewport to the right of the focused card is populated and eager-loaded.
            const pad = this._windowPad || 0;
            start = Math.max(0, centerIndex - this.bufferZone - pad);
            end = Math.min(this.totalItems - 1, centerIndex + this.visibleCount + pad);

            // Ensure we always render at least visibleCount items if totalItems allows it.
            // Symmetrically expand it to the right (if bounded left) or left (if bounded right).
            const currentSize = end - start + 1;
            if (currentSize < this.visibleCount) {
                const deficit = this.visibleCount - currentSize;
                if (start === 0) {
                    end = Math.min(this.totalItems - 1, end + deficit);
                } else if (end === this.totalItems - 1) {
                    start = Math.max(0, start - deficit);
                }
            }
        }

        // ── No-op window fast path ──────────────────────────────────────────
        // If the computed range is identical to the range already in the DOM and
        // every index in it is still materialized, there is nothing to diff.
        // Avoids re-allocating a Set, walking domNodes, and re-sorting children
        // on every D-pad press that stays inside the current window.
        const prevRange = this._renderedRange;
        if (prevRange && prevRange.start === start && prevRange.end === end && this.domNodes.size === end - start + 1) {
            return;
        }
        this._renderedRange = { start, end };
        if (typeof markPerfOperation === 'function') markPerfOperation('VirtualCardRow._updateWindow');

        const requiredIndices = new Set();
        for (let i = start; i <= end; i++) {
            requiredIndices.add(i);
        }

        // 1. Remove nodes that are no longer in the window
        let domChanged = false;

        for (const [index, node] of this.domNodes.entries()) {
            if (!requiredIndices.has(index)) {
                if (node.parentNode === this.track) {
                    this.track.removeChild(node);
                    domChanged = true;
                }
                this.domNodes.delete(index);
            }
        }

        // 2. Add or update required nodes
        for (let i = start; i <= end; i++) {
            if (!this.domNodes.has(i)) {
                const itemData = this.items[i];

                // -----------------------------------------------------------------
                // Safely extract HTML representation from renderCard
                // Ensures legacy JS engines never throw TypeError if card string is nullish
                // -----------------------------------------------------------------
                const tempDiv = document.createElement('div');
                const cardHtml = this.renderCard(itemData);
                tempDiv.innerHTML = (cardHtml || '').trim();
                const cardNode = tempDiv.firstElementChild;

                if (cardNode) {
                    // Position the card absolutely within the relative track
                    // Include sidePadding from layout.css
                    const leftPos = this.sidePadding + i * this.totalItemWidth;
                    cardNode.style.position = 'absolute';

                    const isRtl = document.documentElement.dir === 'rtl';
                    if (isRtl) {
                        cardNode.style.right = `${leftPos}px`;
                    } else {
                        cardNode.style.left = `${leftPos}px`;
                    }

                    cardNode.style.top = '0'; // Assumes uniform height, margins handle spacing
                    // -----------------------------------------------------------------
                    // Explicit Dimensional Calculation & Legacy Coordinate Synchronization
                    // -----------------------------------------------------------------
                    // On legacy and ultra-legacy engines (Chromium < 49 / Tizen 2-3 / webOS 1-3),
                    // runtime CSS custom properties applied via track style.setProperty do not
                    // resolve on element selectors. Setting explicit inline dimensions guarantees
                    // that every card matches this.totalItemWidth mathematically, eliminating
                    // empty spacing gaps between items across all layouts.
                    // -----------------------------------------------------------------
                    if (!this.isExpanding) {
                        let cardWidth = this.itemWidth;
                        if (cardNode.classList.contains('landscape') && !this.isLandscape) {
                            const baseW = this.isModern || this.isExpanded || this.isModernPosters ? 396 : 400;
                            cardWidth = Math.round(baseW * (this.modernMultiplier || this.scale || 1.0));
                        } else if (
                            cardNode.classList.contains('square') &&
                            this.cardType !== 'square' &&
                            this.cardType !== 'artist'
                        ) {
                            cardWidth = Math.round(223 * (this.modernMultiplier || this.scale || 1.0));
                        }
                        cardNode.style.width = `${cardWidth}px`;
                        cardNode.style.marginLeft = '0px';
                        cardNode.style.marginRight = `${this.itemMargin}px`;

                        // -----------------------------------------------------------------
                        // Card Image Surface Height Normalization
                        // -----------------------------------------------------------------
                        // Ensure the card image container's physical height matches the target
                        // aspect ratio (16:9 for landscape, 2:3 for portrait, 1:1 for square)
                        // scaled by user preferences, preventing stretched or squished posters.
                        // -----------------------------------------------------------------
                        const cardImage = cardNode.querySelector('.card-image');
                        if (cardImage && (this.isModern || this.isExpanded || this.isModernPosters)) {
                            let imageHeight;
                            if (
                                cardNode.classList.contains('landscape') ||
                                (this.isLandscape && !cardNode.classList.contains('square'))
                            ) {
                                imageHeight = Math.round(222.75 * (this.modernMultiplier || this.scale || 1.0));
                            } else if (
                                cardNode.classList.contains('square') ||
                                this.cardType === 'square' ||
                                this.cardType === 'artist'
                            ) {
                                imageHeight = Math.round(223 * (this.modernMultiplier || this.scale || 1.0));
                            } else {
                                imageHeight = Math.round(318 * (this.modernMultiplier || this.scale || 1.0));
                            }
                            cardImage.style.setProperty('height', `${imageHeight}px`, 'important');
                        }
                    } else {
                        // In expanding poster mode, reset horizontal margin to align with coordinates
                        cardNode.style.marginLeft = '0px';
                    }

                    // Add index for identifying the card in focus handlers
                    cardNode.dataset.virtualIndex = i;
                    // CRITICAL FOR TIZEN: Older webkits fail to persist JS dataset object graphs through DOM detach.
                    // We must forcefully inject the physical DOM attribute so syncIndex queries can read it perfectly.
                    cardNode.setAttribute('data-virtual-index', i);

                    this.track.appendChild(cardNode);
                    this.domNodes.set(i, cardNode);
                    domChanged = true;

                    // EAGER LOAD: The row natively culls bounds (windowing), so appended nodes are guaranteed
                    // to be within the user's immediate physical view window or pre-buffer.
                    // We forcibly load them to bypass IntersectionObserver, which permanently fails
                    // to track horizontal hardware-composited `translate3d` bounds on old Tizen.
                    const img = cardNode.querySelector('img.lazy');
                    if (img) {
                        lazyLoader.forceLoad(img);
                    }
                }
            }
        }

        // 3. Ensure DOM order exactly matches dataset indexing to prevent FocusManager spatial routing from reversing directions
        // We use a safe differential alignment loop to exclusively move out-of-order elements
        // This prevents Tizen native `blur` events from dumping focus to the document root
        if (domChanged) {
            const expectedChildren = Array.from(this.track.children);
            expectedChildren.sort((a, b) => {
                const idxA = parseInt(a.getAttribute('data-virtual-index') || a.dataset.virtualIndex, 10);
                const idxB = parseInt(b.getAttribute('data-virtual-index') || b.dataset.virtualIndex, 10);
                // Keep the structural dummy div at the beginning
                if (isNaN(idxA)) return -1;
                if (isNaN(idxB)) return 1;
                return idxA - idxB;
            });

            // Perform minimal DOM mutations
            for (let c = 0; c < expectedChildren.length; c++) {
                if (this.track.children[c] !== expectedChildren[c]) {
                    this.track.insertBefore(expectedChildren[c], this.track.children[c]);
                }
            }

            if (this.focusSectionId) {
                focusManager.invalidateCache(this.focusSectionId);
            }
        }
    }

    /**
     * Finds and focuses the virtual item closest to the provided X coordinate.
     * Use to support spatial down/up entry from other rows.
     * @param {number} documentX - The X coordinate of the center of the elements left behind
     */
    focusClosestToX(documentX) {
        if (this.totalItems === 0) return null;

        const trackRect = this.track.getBoundingClientRect();
        const isRtl = document.documentElement.dir === 'rtl';

        let relativeX;
        let bestIndex;

        if (isRtl) {
            relativeX = trackRect.right - documentX;
        } else {
            relativeX = documentX - trackRect.left;
        }

        // Items are placed at: sidePadding + i * totalItemWidth
        // We want to find index i where target center is closest
        bestIndex = Math.round((relativeX - this.sidePadding - this.itemWidth / 2) / this.totalItemWidth);
        bestIndex = Math.max(0, Math.min(this.totalItems - 1, bestIndex));

        this.currentIndex = bestIndex;
        this._updateWindow(this.currentIndex);
        return this.domNodes.get(this.currentIndex);
    }

    /**
     * Finds and focuses the virtual item by its absolute index.
     * Used by NavigationState to restore exact focus when page history pops.
     * @param {number} index - The absolute dataset.virtualIndex to restore
     */
    focusByIndex(index) {
        if (this.totalItems === 0) return null;
        this.currentIndex = Math.max(0, Math.min(this.totalItems - 1, index));
        this._updateWindow(this.currentIndex);
        return this.domNodes.get(this.currentIndex);
    }

    /**
     * FocusManager interaction hook
     * Handles horizontal movement events triggered by the controller.
     * @param {string} direction 'left' or 'right'
     * @param {number} currentIndex The currently focused item's absolute physical index (single source of truth)
     * @returns {HTMLElement|null} The next dom node to focus, or null if bound is hit
     */
    handleMove(direction, currentIndex) {
        // The current index is now passed in directly from the physically active DOM node.
        let nextIndex = currentIndex !== undefined ? currentIndex : this.currentIndex;

        const isLeft = direction === 'left' || direction === 'Left';
        const isRight = direction === 'right' || direction === 'Right';
        const isRtl = document.documentElement.dir === 'rtl';

        if (!isLeft && !isRight) {
            return null; // Ignore non-horizontal movement
        }

        if (isRtl) {
            if (isLeft) nextIndex++;
            else if (isRight) nextIndex--;
        } else {
            if (isLeft) nextIndex--;
            else if (isRight) nextIndex++;
        }

        if (nextIndex < 0 || nextIndex >= this.totalItems) {
            return null; // At boundaries, let FocusManager handle normal wrap/exit logic
        }

        // 1. Update our internal state (for vertical navigation restoration)
        this.currentIndex = nextIndex;

        // 2. Make sure the target is rendered (the window itself shifts lazily)
        this._ensureWindow(this.currentIndex);

        // 3. Return the newly guaranteed DOM node for FocusManager to focus on
        return this.domNodes.get(this.currentIndex);
    }

    /**
     * Resets internal index tracking back to an existing DOM node and updates window.
     * Needed when focus jumps to this row from another vertical section or focus restoration.
     * @param {HTMLElement} targetNode
     */
    syncIndexFromNode(targetNode) {
        if (targetNode && targetNode.dataset && targetNode.dataset.virtualIndex !== undefined) {
            const index = parseInt(targetNode.dataset.virtualIndex, 10);
            if (!isNaN(index)) {
                this.currentIndex = index;
                this._updateWindow(this.currentIndex);
            }
        }
    }

    /**
     * =========================================================================
     * ENSURE ITEM AND FORWARD BUFFER ARE RENDERED
     * =========================================================================
     * Guarantees that the specified card (by ID or index) and a full forward buffer
     * of subsequent items are rendered into the DOM with eager image loading.
     *
     * Without rendering the forward buffer, focus restoration lands on a card at
     * the end of the initial boot window, leaving the rest of the row to the right
     * completely blank and unpopulated until subsequent navigation occurs.
     *
     * @param {string|number} target - Item ID or numeric index to locate
     * @returns {HTMLElement|null} The resolved card element in the DOM
     * =========================================================================
     */
    ensureItemRendered(target) {
        if (target === undefined || target === null) return null;

        let index = -1;
        if (typeof target === 'number') {
            index = target;
        } else {
            const targetStr = String(target).replace(/-/g, '').toLowerCase();
            index = this.items.findIndex((item) => {
                const id = String(item.Id || item.id || '')
                    .replace(/-/g, '')
                    .toLowerCase();
                return id === targetStr;
            });
        }

        // Return null if item cannot be resolved within this row collection
        if (index < 0 || index >= this.totalItems) {
            return null;
        }

        // Synchronize index and render target card plus forward buffer ahead
        this.currentIndex = index;
        this._updateWindow(this.currentIndex);
        return this.domNodes.get(this.currentIndex) || null;
    }

    /**
     * =========================================================================
     * Touch-Scroll Window Synchronization (TouchHorizontalScroller)
     * =========================================================================
     * Dynamically shifts the rendered virtual card window to match an arbitrary
     * finger-driven scroll position without moving UI focus. The card closest
     * to the viewport center determines the sliding window. Only recomputes
     * when the center card index changes to minimize DOM manipulation overhead.
     *
     * @param {number} x - Current scroll position in track coordinate space (px)
     */
    syncScrollToPosition(x) {
        if (this.totalItems === 0) {
            return;
        }
        const containerWidth = this.track.parentElement ? this.track.parentElement.clientWidth : window.innerWidth;
        const centerPos = x + containerWidth / 2;
        const centerIndex = Math.max(
            0,
            Math.min(
                this.totalItems - 1,
                Math.round((centerPos - this.sidePadding - this.itemWidth / 2) / this.totalItemWidth)
            )
        );
        if (centerIndex !== this._touchWindowIndex) {
            this._touchWindowIndex = centerIndex;
            this._updateWindow(centerIndex);
        }
    }

    /**
     * =========================================================================
     * Touch-Scroll Gesture Finalizer
     * =========================================================================
     * Finalizes touch swipe gesture: records the card closest to the screen center
     * as the active index so subsequent TV D-pad or remote arrow presses seamlessly
     * resume navigation from the exact visible card.
     *
     * @param {number} x - Final scroll offset in track coordinate space (px)
     */
    endTouchScroll(x) {
        this._touchWindowIndex = null;
        if (this.totalItems === 0) {
            return;
        }
        const containerWidth = this.track.parentElement ? this.track.parentElement.clientWidth : window.innerWidth;
        const centerPos = x + containerWidth / 2;
        this.currentIndex = Math.max(
            0,
            Math.min(
                this.totalItems - 1,
                Math.round((centerPos - this.sidePadding - this.itemWidth / 2) / this.totalItemWidth)
            )
        );
        this._updateWindow(this.currentIndex);
    }

    /**
     * Compute the total scrollable width of the track mathematically, without touching the DOM.
     * Prevents synchronous layout flushes when retrieved by ScrollController.
     * @returns {number}
     */
    getTrackWidth() {
        // -------------------------------------------------------------
        // Mathematical Scroll Boundary Logic
        // -------------------------------------------------------------
        // In the expanding layout, we expand posters by exactly 375px on focus.
        // To prevent layout clipping and allow the last card in the row to
        // scroll fully into view, we must include the 375px expansion buffer
        // in our calculated mathematical track width (matching the DOM track
        // width style set inside the constructor).
        // -------------------------------------------------------------
        const isExpanding = document.documentElement.getAttribute('data-layout-media-rows') === 'expanding';
        const expansion =
            isExpanding && !this.isLandscape && this.cardType !== 'square' && this.cardType !== 'artist'
                ? 375 * (this.modernMultiplier || 1.0)
                : 0;
        return this.totalItems * this.totalItemWidth + this.sidePadding * 2 + expansion;
    }

    /**
     * Compute the exact left position of an item relative to the track computationally.
     * Prevents `element.offsetLeft` forced layouts.
     * @param {number} index - The absolute physical index of the item
     * @returns {number}
     */
    getItemPosition(index) {
        return this.sidePadding + index * this.totalItemWidth; // Matches leftPos calculation in constructor / _updateWindow
    }
}
