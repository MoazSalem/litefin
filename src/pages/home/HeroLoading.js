import { api } from '../../api/index.js';
import { focusManager } from '../../ui/FocusManager.js';
import { storage } from '../../utils/StorageService.js';
import { pluginManager } from '../../plugins/PluginManager.js';
import HeroCarousel from '../../ui/HeroCarousel.js';
import { log } from './HomeConfig.js';

export const HeroLoading = {
    /**
     * Inserts a static placeholder inside the hero carousel container while
     * carousel data loads. Keeps the hero area sized correctly — no animated
     * shimmer, just dark rectangles that prevent layout shift.
     * @private
     */
    _insertHeroSkeleton() {
        const placeholder = this.$('#home-hero-placeholder');
        if (!placeholder) return;

        const { carouselStyle, isCompact } = this._applyHeroStyle(placeholder);

        // -------------------------------------------------------------------------
        // Safe Theme Color Retrieval for Legacy Environments
        // -------------------------------------------------------------------------
        // On ultra-legacy webviews (such as Tizen 3.0 or legacy WebOS WebKit engines),
        // CSSStyleDeclaration.getPropertyValue() returns null when custom CSS properties
        // are not natively resolved or prior to polyfill injection. Calling .trim()
        // directly on null triggers a fatal startup exception:
        // "ERR: Cannot read property 'trim' of null".
        // -------------------------------------------------------------------------
        const rawPrimaryRgb = getComputedStyle(document.documentElement).getPropertyValue('--jf-primary-btn-color-rgb');
        const primaryRgb = (rawPrimaryRgb ? rawPrimaryRgb.trim() : '') || '255, 255, 255';

        placeholder.innerHTML = `
            <div id="hero-carousel-container" 
                 class="hero-carousel-container ${carouselStyle} ${isCompact ? 'compact' : ''} skeleton focusable" 
                 data-focus-class="hero-focused"
                 tabindex="0">
                <div class="hero-carousel">
                    <div class="hero-carousel-track">
                        <div class="hero-item active">
                            <div class="hero-backdrop" style="background: rgba(${primaryRgb}, 0.6);"></div>
                            <div class="hero-content">
                                <div class="hero-logo-skeleton" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                                <div class="hero-meta-row-skeleton" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                                <div class="hero-description-skeleton" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                                <div class="hero-description-skeleton-2" style="background: rgba(${primaryRgb}, 0.6); border-radius: 8px;"></div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        focusManager.register('home-hero', placeholder, {
            orientation: 'horizontal',
            selector: '#hero-carousel-container',
            defaultFocusSelector: '#hero-carousel-container',
            leaveDown: () => this._getFirstLiveRowSectionName(),
            leaveLeft: 'sidebar'
        });
    },

    /**
     * Loads items for the hero carousel and initializes the component.
     * Picks 5 random items from the user's libraries.
     */
    async _loadHeroCarousel() {
        try {
            log.info('Loading Hero Carousel items...');
            const heroCount = storage.getItem('pref:heroCarouselCount');
            const limit = heroCount ? parseInt(heroCount, 10) : 5;

            // =================================================================
            // HERO CAROUSEL DATA FILTERS RESOLUTION
            // =================================================================
            // Check if the user has enabled the "Ignore Watched Content" preference.
            // The Jellyfin 'IsUnplayed' server-side filter works for Movies but not
            // for Series (where play state is tracked per-episode). When the filter
            // is active we make separate requests: Movies with the server-side
            // 'IsUnplayed' filter, and Series fetched normally then filtered
            // client-side by checking UserData.Played.
            const ignoreWatched = storage.getItem('pref:heroCarouselIgnoreWatched') === 'true';
            const fields =
                'Overview,ImageTags,ProductionYear,RunTimeTicks,OfficialRating,CommunityRating,ParentLogoImageTag,ParentLogoItemId,SeriesId,ProviderIds,MediaSourceCount';
            const imageTypes = 'Primary,Backdrop,Logo';

            let items = [];

            // Try single-pass fetch via Litefin Plugin endpoint
            const pluginHero = await api.getHomeHero({ limit, ignoreWatched });

            // Validate that the plugin response is non-empty and does not contain invalid zero IDs
            // If the server-side plugin returns Id: "0", fall back immediately to native item queries.
            const hasInvalidIds = pluginHero?.Items?.some((item) => !item.Id || item.Id === '0');
            if (pluginHero && Array.isArray(pluginHero.Items) && pluginHero.Items.length > 0 && !hasInvalidIds) {
                items = pluginHero.Items;
            } else if (ignoreWatched) {
                // Fallback: Fetch unplayed movies (IsUnplayed works correctly for Movies)
                const moviesResponse = await api.getItems({
                    SortBy: 'Random',
                    Recursive: true,
                    Limit: limit,
                    Fields: fields,
                    EnableImageTypes: imageTypes,
                    IncludeItemTypes: 'Movie',
                    Filters: 'HasBackdrop,IsUnplayed'
                });

                if (!this._isMounted) return;

                const movies = moviesResponse.Items || [];

                // Fetch series and filter client-side (IsUnplayed doesn't work for Series)
                const seriesResponse = await api.getItems({
                    SortBy: 'Random',
                    Recursive: true,
                    Limit: limit,
                    Fields: `${fields},UserData`,
                    EnableImageTypes: imageTypes,
                    IncludeItemTypes: 'Series',
                    Filters: 'HasBackdrop'
                });

                if (!this._isMounted) return;

                const series = (seriesResponse.Items || []).filter(
                    (item) => !item.UserData || item.UserData.Played !== true
                );

                // Combine and randomly pick 'limit' items
                const combined = [...movies, ...series];
                items = combined.sort(() => Math.random() - 0.5).slice(0, limit);
            } else {
                // Fallback: No filter — single fetch for both types
                const response = await api.getItems({
                    SortBy: 'Random',
                    Recursive: true,
                    Limit: limit,
                    Fields: fields,
                    EnableImageTypes: imageTypes,
                    IncludeItemTypes: 'Movie,Series',
                    Filters: 'HasBackdrop'
                });

                if (!this._isMounted) return;

                items = response.Items || [];
            }
            if (items.length === 0) {
                log.info('No hero items found, skipping carousel.');
                return;
            }

            // 1. Initialize the carousel component first so the active slide mounts immediately
            this._hero = new HeroCarousel({ items });

            // 2. Enrich with MDBList Metadata in the background. If plugins are already
            //    loaded, start staggered enrichment immediately; otherwise wait for ready.
            if (pluginManager.isReady) {
                this._enrichHeroItemsWithMdbList(items).catch((err) => log.warn('Hero MDBList enrichment error', err));
            } else {
                this._scheduleHeroMdbEnrichment(items);
            }

            this._mountHeroCarousel();
        } catch (e) {
            log.error('Failed to load Hero Carousel', e);
        }
    }
};
