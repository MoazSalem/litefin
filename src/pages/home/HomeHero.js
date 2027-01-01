import { focusManager } from '../../ui/FocusManager.js';
import { scrollController } from '../../ui/ScrollController.js';
import { idleGate } from '../../utils/IdleGate.js';
import { storage } from '../../utils/StorageService.js';
import { pluginManager } from '../../plugins/PluginManager.js';
import HeroCarousel from '../../ui/HeroCarousel.js';
import { log } from './HomeConfig.js';

export const HomeHero = {
    /**
     * Attaches MDBList ratings to hero items (mutates items in place).
     * No-op when the MDBList plugin or the hero ratings preference is disabled.
     *
     * @param {Array} items - Hero carousel items
     * @returns {Promise<boolean>} True if enrichment ran
     * @private
     */
    async _enrichHeroItemsWithMdbList(items) {
        if (!items || items.length === 0) return false;
        if (storage.getItem('pref:heroCarouselMdbList') === 'false') return false;
        if (!pluginManager.isEnabled('mdblist-ratings')) return false;
        const mdblist = pluginManager.getPlugin('mdblist-ratings');
        if (!mdblist || !mdblist.plugin) return false;

        // Skip immediately if the plugin's server endpoints were flagged as unavailable
        if (mdblist.plugin._isServerAvailable === false) {
            log.info('MDBList server plugin capability unavailable for this session; skipping hero enrichment.');
            return false;
        }

        log.info('Enriching hero items with MDBList data (staggered)...');
        try {
            const enrichItem = async (item, index) => {
                if (!item || item._mdbMetadata || mdblist.plugin._isServerAvailable === false) return;
                // Prefer ProviderIds.Imdb and pass the item to avoid extra API calls; skip awards for carousel performance
                const imdbId = item.ProviderIds?.Imdb || item.ProviderIds?.imdb;
                const meta = await mdblist.plugin.getItemMetadata(item.Id, imdbId, false, item);
                if (meta) {
                    item._mdbMetadata = meta;
                    // Update the slide's meta row whether or not it is showing: slides are built
                    // once, so a slide that was not active when its ratings arrived never got them
                    if (this._hero && typeof this._hero.updateSlideMeta === 'function') {
                        this._hero.updateSlideMeta(index);
                    }
                }
            };

            // Enrich the active hero slide (index 0) first
            await enrichItem(items[0], 0);

            // Stagger remaining slides (1..N) with delays between requests
            if (items.length > 1) {
                const enrichRemaining = async () => {
                    for (let i = 1; i < items.length; i++) {
                        if (!this._isMounted || mdblist.plugin._isServerAvailable === false) break;

                        // Pause the staggered loop whenever user is actively pressing keys or scrolling
                        const isScrolling =
                            (scrollController && scrollController.isAnimating) ||
                            (typeof window !== 'undefined' &&
                                window.__scrollController &&
                                window.__scrollController.isAnimating);
                        const isUserActive = !idleGate.isBootLocked() && idleGate.isUserActive(2000);
                        if (isScrolling || isUserActive) {
                            await new Promise((resolve) => idleGate.runWhenIdle(resolve, 2000, 0));
                        } else {
                            await new Promise((resolve) => setTimeout(resolve, 350));
                        }

                        if (!this._isMounted || mdblist.plugin._isServerAvailable === false) break;
                        await enrichItem(items[i], i);
                    }
                };
                enrichRemaining().catch((err) => log.warn('Staggered hero MDBList enrichment error', err));
            }
        } catch (err) {
            log.warn('Enriching hero items failed, continuing with partial data', err);
        }
        return true;
    },

    /**
     * Waits for the plugin system and enriches hero items with MDBList ratings.
     *
     * @param {Array} items - Items backing the current hero carousel
     * @private
     */
    _scheduleHeroMdbEnrichment(items) {
        pluginManager
            .whenReady()
            .then(() => this._enrichHeroItemsWithMdbList(items))
            .catch((err) => log.warn('Deferred hero MDBList enrichment failed', err));
    },

    /**
     * Initializes the HeroCarousel component from a pre-fetched items array.
     * Extracted from _loadHeroCarousel() so it can be reused during cache restoration
     * without making any network calls — the items are already in memory.
     *
     * @param {Array} items - Previously fetched hero carousel items
     */
    _initHeroCarouselFromItems(items) {
        try {
            // Build the carousel instance from the cached items list
            this._hero = new HeroCarousel({ items });

            if (this._mountHeroCarousel()) log.info('Hero carousel restored from cache.');
        } catch (e) {
            log.error('Failed to initialize Hero Carousel from cache', e);
        }
    },

    _applyHeroStyle(placeholder) {
        // Fallback to high-performance immersive style by default for fluid TV navigation
        const carouselStyle = storage.getItem('pref:heroCarouselStyle') || 'immersive-performance';
        const isCompact = storage.getItem('pref:heroCarouselCompact') !== 'false';

        placeholder.className = '';
        placeholder.classList.add(`style-${carouselStyle}`);
        if (isCompact) {
            placeholder.classList.add('style-compact');
        }
        return { carouselStyle, isCompact };
    },

    /** Fresh and restored slides use the same focus and row links. */
    _mountHeroCarousel() {
        const placeholder = this.$('#home-hero-placeholder');
        if (!placeholder) return false;
        this._applyHeroStyle(placeholder);

        // Render the hero carousel and initialize its event listeners
        placeholder.innerHTML = this._hero.render();
        this._hero.init(placeholder.firstElementChild);

        // Seamless focus re-establishment: if the hero was the active focus target,
        // re-establish focus on the newly rendered live carousel container.
        // When initial focus is configured for first-row, avoid claiming focus if
        // nothing is focused yet during early startup.
        const activeSec = focusManager.getActiveSection();
        const curFocused = focusManager.getFocused();
        const initialFocusPref = storage.getItem('pref:homeInitialFocus') || 'first-row';
        const shouldFocusHeroByDefault = initialFocusPref !== 'first-row';
        if (
            activeSec === 'home-hero' ||
            (shouldFocusHeroByDefault && (!curFocused || !document.contains(curFocused))) ||
            placeholder.contains(curFocused)
        ) {
            if (!focusManager.isTrapped()) {
                this.setActiveSection('home-hero', false);
                focusManager.focusElement(placeholder.firstElementChild, {
                    instantScroll: true,
                    skipScroll: true
                });
            }
        }

        // Relink the first rendered row and the hero carousel now that the hero has initialized
        const container = this.$('#home-rows');
        if (container) {
            const firstRow =
                container.querySelector('section[data-row-id]:not(.media-row--skeleton)') ||
                container.querySelector('section[data-row-id]');
            if (firstRow) {
                const firstRowId = firstRow.getAttribute('data-row-id');
                this._relinkAdjacentSections(container, firstRow, firstRowId);
            }
        }
        return true;
    }
};
