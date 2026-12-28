/**
 * ============================================================================
 * Litefin Tizen - Card Renderer
 * ============================================================================
 * Shared utility for generating HTML media cards.
 * Replaces duplicate logic in Page.js and MediaGrid.js.
 * ============================================================================
 */

import { api } from '../api/index.js';
import { escapeHtml } from './Utils.js';
import { seerrCardState } from '../api/seerrNormalize.js';
import { imageService } from './ImageService.js';
import { i18n } from './i18n.js';
import { storage } from './StorageService.js';
import { shouldShowScore } from './visibility.js';
import { detailsIcons, getStaticIcon } from './Icons.js';
import { platformInfo } from './PlatformInfo.js';
import { animeMarkerService } from './AnimeMarkerService.js';

class CardRenderer {
    /**
     * HTML output cache: keyed by item.Id, scoped to the current render context.
     * Invalidated automatically when options change or clearCache() is called.
     * Prevents redundant image URL resolution, BlurHash lookup, quality badge
     * computation, and string building when cards are re-rendered for the same
     * data (e.g. progressive grid chunk append/prepend after focus changes).
     */
    static _htmlCache = new Map();
    static _htmlCacheKey = null;
    static _markerListenerAttached = false;

    /**
     * In-memory cache of recent media item objects keyed by normalized item ID and raw ID.
     * Retains item metadata (MediaStreams, Tags, SeriesId, etc.) across render cycles
     * so that asynchronous background updates (such as anime marker and audio stream resolution)
     * can dynamically re-evaluate badges without requiring redundant server roundtrips.
     * Bounded to a strict capacity limit to prevent memory bloat on low-memory TV environments.
     *
     * @type {Map<string, Object>}
     * @private
     */
    static _itemCache = new Map();
    static _MAX_ITEM_CACHE_CAPACITY = 500;

    /**
     * Capacity bound for the HTML output cache above. Without a cap, every
     * distinct card rendered in a prefs epoch retains its full HTML string
     * for the lifetime of the page (a 10k-item library scroll-through pins
     * megabytes of markup strings on low-RAM TVs). Mirrors the item cache.
     *
     * @type {number}
     * @private
     */
    static _MAX_HTML_CACHE_CAPACITY = 500;

    /**
     * Lazily binds anime marker cache invalidation and live DOM badge patching
     * to prevent TDZ circular evaluation issues.
     */
    static _initMarkerListener() {
        if (!CardRenderer._markerListenerAttached && typeof animeMarkerService?.onMarkersLoaded === 'function') {
            CardRenderer._markerListenerAttached = true;
            animeMarkerService.onMarkersLoaded((seriesId, parsedData) => {
                CardRenderer.clearCache();
                CardRenderer._updateRenderedCards(seriesId, parsedData);
            });
        }
    }

    /**
     * Dynamically patches rendered cards in the active DOM matching a series ID
     * once companion marker classifications finish loading asynchronously.
     * Guarantees that Content (Filler, Mixed Canon/Filler, Recap) and Audio (Subbed,
     * Dubbed, Subbed/Dubbed) badges appear on screen immediately without requiring
     * a page navigation cycle or full page reload.
     *
     * @param {string} seriesId - Jellyfin series identifier (raw or normalized)
     * @param {Object} parsedData - Parsed markers containing episode mappings and match flags
     * @private
     */
    static _updateRenderedCards(seriesId, parsedData) {
        // Fast-path guard: ignore empty parameters or non-browser environments
        if (!seriesId || !parsedData || typeof document === 'undefined') return;

        // Standardize target series identifier for consistent DOM comparison
        const targetSeriesId = animeMarkerService.normalizeId(seriesId);
        if (!targetSeriesId) return;

        // Query cards matching either normalized or raw series ID attribute
        let cards = document.querySelectorAll(
            `button[data-series-id="${targetSeriesId}"], button[data-series-id="${seriesId}"]`
        );

        // Fallback sweep: if no exact attribute match found, scan all buttons with series IDs or cached item references
        if (!cards || cards.length === 0) {
            const candidates = document.querySelectorAll('button[data-item-id]');
            const matched = [];
            for (let i = 0; i < candidates.length; i++) {
                const btn = candidates[i];
                const attr = btn.getAttribute('data-series-id') || btn.getAttribute('data-raw-series-id');
                if (attr && animeMarkerService.normalizeId(attr) === targetSeriesId) {
                    matched.push(btn);
                    continue;
                }
                const itemId = btn.getAttribute('data-item-id');
                if (itemId) {
                    const cachedItem =
                        CardRenderer._itemCache.get(animeMarkerService.normalizeId(itemId)) ||
                        CardRenderer._itemCache.get(itemId);
                    if (
                        cachedItem?.SeriesId &&
                        animeMarkerService.normalizeId(cachedItem.SeriesId) === targetSeriesId
                    ) {
                        matched.push(btn);
                    }
                }
            }
            cards = matched;
        }

        if (!cards || cards.length === 0) return;

        // --------------------------------------------------------------------
        // User Preference Guard: Anime & Audio Classification Badges
        // --------------------------------------------------------------------
        // Features are disabled by default; check if either content or audio badges are enabled.
        // --------------------------------------------------------------------
        const showContent =
            storage.getItem('pref:showAnimeContentBadges') === 'true' ||
            (storage.getItem('pref:showAnimeContentBadges') === null &&
                storage.getItem('pref:showAnimeMarkers') === 'true');
        const showAudio =
            storage.getItem('pref:showAudioBadges') === 'true' ||
            (storage.getItem('pref:showAudioBadges') === null && storage.getItem('pref:showAnimeMarkers') === 'true');

        if (!showContent && !showAudio) return;

        cards.forEach((card) => {
            const itemId = card.getAttribute('data-item-id');
            const itemType = card.getAttribute('data-item-type') || card.getAttribute('data-type');
            if (!itemId || (itemType && itemType !== 'Episode')) return;

            // Target card image container where badges are anchored
            const cardImage = card.querySelector('.card-image') || card;
            if (!cardImage) return;

            // Retrieve original media item object from cache
            const normalizedEpId = animeMarkerService.normalizeId(itemId);
            let item = CardRenderer._itemCache.get(normalizedEpId) || CardRenderer._itemCache.get(itemId);

            // Construct lightweight fallback model if item was evicted from memory
            if (!item) {
                item = {
                    Id: itemId,
                    SeriesId: targetSeriesId,
                    Type: itemType || 'Episode'
                };
            }

            // Fast guard: ensure item is verified as anime
            if (!animeMarkerService.isAnime(item, parsedData)) return;

            // Resolve all applicable episode badges according to active user preferences
            const pills = animeMarkerService.getEpisodePills(item, parsedData, {
                showContentBadges: showContent,
                showAudioBadges: showAudio
            });

            // Locate existing anime pill container if already mounted
            let pillsRow =
                card.querySelector('.card-anime-pills') ||
                (cardImage.querySelector && cardImage.querySelector('.card-anime-pills'));

            if (!pills || pills.length === 0) {
                if (pillsRow) {
                    if (typeof pillsRow.remove === 'function') {
                        pillsRow.remove();
                    } else if (pillsRow.parentNode) {
                        pillsRow.parentNode.removeChild(pillsRow);
                    }
                }
                return;
            }

            if (!pillsRow) {
                pillsRow = document.createElement('div');
                pillsRow.className = 'anime-pills-row card-anime-pills';
                const container = card.querySelector('.card-title-row') || cardImage;
                container.appendChild(pillsRow);
            } else {
                pillsRow.textContent = '';
                if (pillsRow.innerHTML !== undefined) {
                    pillsRow.innerHTML = '';
                }
            }

            pills.forEach((pill) => {
                const span = document.createElement('span');
                span.className = `anime-pill anime-pill-${pill.type}`;
                span.setAttribute('data-pill-id', pill.id);
                span.textContent = pill.label;
                pillsRow.appendChild(span);
            });
        });
    }

    /**
     * Clear the HTML output cache. Call this when items, viewMode, columns,
     * or any other rendering option changes.
     */
    static clearCache() {
        this._htmlCache.clear();
        this._htmlCacheKey = null;
        this._prefs = null;
    }

    /**
     * Card preferences, read once per render pass. A row or grid renders all
     * its cards in one synchronous loop; reading each preference per card
     * cost 6 storage reads per card on a cache hit and about 18 on a miss,
     * each parsing the whole settings object when settings are per user.
     * The snapshot is dropped when the current task ends and by clearCache().
     */
    static _prefs = null;

    static _getPrefs() {
        if (CardRenderer._prefs) return CardRenderer._prefs;
        // Global BlurHash defaults to disabled on c26 / ancient Chrome when unset
        const blurhashPref = storage.getItem('litefin:disableBlurhash');
        const prefs = {
            libraryThumbMode: storage.getItem('pref:libraryThumbMode') || 'off',
            preferBackdrops: storage.getItem('pref:preferBackdropsOverThumbs') === 'true',
            globalBlurHashDisabled: blurhashPref !== null ? blurhashPref === 'true' : platformInfo.isAncientChrome,
            libraryBlurHashDisabled: storage.getItem('pref:disableLibraryBlurhash') !== 'false',
            // Raw values: part of the HTML cache key as stored
            hideLibraryLabels: storage.getItem('pref:hideLibraryLabels'),
            cardLabelStyle: storage.getItem('pref:cardLabelStyle'),
            preferEpisodeImages: storage.getItem('pref:preferEpisodeImagesLocal') === 'true',
            hideProgressBar: storage.getItem('pref:hideProgressBar') === 'true',
            hideEpisodeCounts: storage.getItem('pref:hideEpisodeCounts') === 'true',
            showMediaSourceCounts: storage.getItem('pref:showMediaSourceCounts') !== 'false',
            useEpisodeBadges: storage.getItem('pref:useEpisodeBadges') !== 'false',
            useSeasonBadges: storage.getItem('pref:useSeasonBadges') === 'true',
            swapEpisodeTitles: storage.getItem('pref:swapEpisodeTitles') === 'true',
            showFavoriteBadges: storage.getItem('pref:showFavoriteBadges') === 'true',
            showQualityBadges: storage.getItem('pref:showQualityBadges') === 'true',
            // On-artwork rating badge (disabled by default; the source list grows with MDBList later)
            cardRatingsEnabled: storage.getItem('pref:cardRatingsEnabled') === 'true',
            cardRatingSource: storage.getItem('pref:cardRatingSource') || 'community',
            cardRatingIcon: storage.getItem('pref:cardRatingIcon') || 'star',
            // Anime content badges (Filler/Mixed/Recap) - disabled by default
            showAnimeContentBadges:
                storage.getItem('pref:showAnimeContentBadges') === 'true' ||
                (storage.getItem('pref:showAnimeContentBadges') === null &&
                    storage.getItem('pref:showAnimeMarkers') === 'true'),
            // Audio classification badges (Subbed/Dubbed) - disabled by default
            showAudioBadges:
                storage.getItem('pref:showAudioBadges') === 'true' ||
                (storage.getItem('pref:showAudioBadges') === null &&
                    storage.getItem('pref:showAnimeMarkers') === 'true')
        };
        // Each of these shapes the markup the HTML cache keeps, so all of them are
        // part of its key: a changed setting rebuilds the cards once
        prefs.markupKey = Object.keys(prefs)
            .map((name) => prefs[name])
            .join('|');
        CardRenderer._prefs = prefs;
        // A setting changed later (in another task) is picked up by the next render pass
        Promise.resolve().then(() => {
            if (CardRenderer._prefs === prefs) CardRenderer._prefs = null;
        });
        return prefs;
    }

    /**
     * Determines whether the given item represents a JellyEmu game ROM.
     * Checks Tags, Type, MediaType, and Path extension semantics.
     *
     * @param {Object} item
     * @returns {boolean}
     */
    static isGame(item) {
        if (!item) return false;

        // 1. Tag check (primary marker set by JellyEmu)
        if (Array.isArray(item.Tags) && item.Tags.includes('JellyEmu')) return true;

        // 2. Type or MediaType check
        if (item.Type === 'Game' || item.MediaType === 'Game') return true;

        // 3. Fallback: Check if container or Path has known ROM extensions or Book type with game-like tags
        if (item.Type === 'Book') {
            if (
                Array.isArray(item.Tags) &&
                item.Tags.some((t) =>
                    /^(NES|SNES|GBA|GBC|GB|N64|PSX|Genesis|MegaDrive|GameGear|MAME|Arcade|Atari|NeoGeo|JellyEmu)$/i.test(
                        t
                    )
                )
            ) {
                return true;
            }
            if (
                item.Path &&
                /\.(nes|sfc|smc|gba|gbc|gb|z64|n64|v64|iso|bin|cue|chd|md|gen|gg|zip|7z)$/i.test(item.Path)
            ) {
                return true;
            }
        }

        return false;
    }

    /**
     * Extracts the primary console/platform tag for a JellyEmu game.
     *
     * @param {Object} item
     * @returns {string} Platform name (e.g. 'SNES', 'GBA', 'PSX')
     */
    static getGamePlatformTag(item) {
        if (!item) return '';

        // Known console names / abbreviations to detect
        const knownPlatforms = [
            'NES',
            'SNES',
            'GBA',
            'GBC',
            'GB',
            'N64',
            'NDS',
            '3DS',
            'PSX',
            'PS1',
            'PS2',
            'PSP',
            'Genesis',
            'MegaDrive',
            'MasterSystem',
            'GameGear',
            'Dreamcast',
            'Saturn',
            'Arcade',
            'MAME',
            'NeoGeo',
            'Atari2600',
            'Atari7800',
            'Wonderswan'
        ];

        if (Array.isArray(item.Tags)) {
            // First check for known platform abbreviations
            for (const platform of knownPlatforms) {
                const found = item.Tags.find((t) => t.toLowerCase() === platform.toLowerCase());
                if (found) return found.toUpperCase();
            }

            // Otherwise extract any tag that isn't a generic internal tag
            const skipTags = new Set(['JellyEmu', 'Game', 'MultiDisc', 'Unknown', 'Unsupported', 'Rom', 'Roms']);
            const candidate = item.Tags.find((t) => !skipTags.has(t));
            if (candidate) return candidate;
        }

        // Fallback: Check item.Path or item.Name for console markers
        if (item.Path) {
            for (const platform of knownPlatforms) {
                const regex = new RegExp(`[/\\\\](Nintendo - )?${platform}[/\\\\]`, 'i');
                if (regex.test(item.Path)) return platform.toUpperCase();
            }
        }

        return '';
    }

    /**
     * Generate Game Platform Badge HTML if item is a game ROM.
     * Rendered as a frosted-glass pill badge.
     * @param {Object} item
     * @returns {string} HTML string
     */
    static getGameBadgeHtml(item) {
        if (!CardRenderer.isGame(item)) return '';
        const platform = CardRenderer.getGamePlatformTag(item);
        if (!platform) return '';
        return `
            <div class="game-card-badge" title="${escapeHtml(platform)}">
                <span class="game-badge-text">${escapeHtml(platform)}</span>
            </div>
        `;
    }

    /**
     * Generate Played (Check Mark) Badge HTML if item is played
     * @param {Object} item
     * @returns {string} HTML string
     */
    static getPlayedBadgeHtml(item) {
        if (!item || !item.UserData || !item.UserData.Played) return '';
        const isMusic =
            item.Type === 'MusicArtist' ||
            item.Type === 'Artist' ||
            item.Type === 'MusicAlbum' ||
            item.Type === 'Audio';
        if (isMusic) return '';
        return `
            <div class="played-badge">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
            </div>
        `;
    }

    /**
     * ========================================================================
     * Generate Favorite Badge HTML (Heart Icon)
     * ========================================================================
     * Inspects UserData to verify if the media item is flagged as a favorite.
     * Controlled by the 'pref:showFavoriteBadges' user preference switch.
     * Positioned at the bottom-left corner of the card artwork.
     * ========================================================================
     * @param {Object} item - Media item payload with UserData
     * @returns {string} Badge markup string or empty string
     */
    static getFavoriteBadgeHtml(item) {
        // Guard check for missing payload or uninitialized UserData metadata
        if (!item || !item.UserData || !item.UserData.IsFavorite) {
            return '';
        }

        // Verify if user preference permits favorite badges (off by default)
        if (!CardRenderer._getPrefs().showFavoriteBadges) {
            return '';
        }

        // Render sleek heart icon badge matching the universal design system
        return `
            <div class="favorite-badge" title="${escapeHtml(i18n.t('Favorite'))}">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                </svg>
            </div>
        `;
    }

    /**
     * Patch a rendered card element's UserData overlays (played badge,
     * favorite badge, and resume progress bar) in place without rebuilding
     * the card or triggering image reloads.
     *
     * @param {HTMLElement} cardEl - The `.media-card` DOM node
     * @param {Object} item - Item object with updated UserData
     */
    static patchCardUserData(cardEl, item) {
        if (!cardEl || !item) return;

        // List/meta cards keep badges inside .card-title-row; standard cards
        // keep overlay badges directly inside .card-image.
        const host = cardEl.querySelector('.card-title-row') || cardEl.querySelector('.card-image');
        if (!host) return;

        // Sync played checkmark badge against current UserData.Played state
        const existingPlayed = host.querySelector('.played-badge');
        const nextPlayedHtml = CardRenderer.getPlayedBadgeHtml(item);
        if (nextPlayedHtml && !existingPlayed) {
            host.insertAdjacentHTML('beforeend', nextPlayedHtml);
        } else if (!nextPlayedHtml && existingPlayed) {
            existingPlayed.remove();
        }

        // Sync favorite heart badge against current UserData.IsFavorite state
        const existingFav = host.querySelector('.favorite-badge');
        const nextFavHtml = CardRenderer.getFavoriteBadgeHtml(item);
        if (nextFavHtml && !existingFav) {
            host.insertAdjacentHTML('beforeend', nextFavHtml);
        } else if (!nextFavHtml && existingFav) {
            existingFav.remove();
        }

        // Clear progress bar once an item is marked played or its ticks reset
        const userData = item.UserData || {};
        if (userData.Played || !userData.PlaybackPositionTicks) {
            const progressEl = cardEl.querySelector('.card-progress, .progress-bar-container');
            if (progressEl) progressEl.remove();
        }
    }

    /**
     * Generate Quality (Resolution/HDR) Badge HTML
     * @param {Object} item
     * @returns {string} HTML string
     */
    static getQualityBadgeHtml(item) {
        if (!item) return '';
        // Game ROMs do not have video resolution/HDR streams
        if (CardRenderer.isGame(item)) return '';
        if (!CardRenderer._getPrefs().showQualityBadges) return '';

        let width = item.Width;
        let height = item.Height;

        // Dynamic range flags for metadata inspection
        let isHdr = false;
        let isHdr10Plus = false;
        let isDovi = false;

        /*
         * Extract video stream attributes from media source container metadata.
         * We inspect VideoRange, VideoRangeType, Profile, Title, and Codec strings.
         */
        if (item.MediaSources && item.MediaSources.length > 0) {
            const source = item.MediaSources[0];
            if (source.Width) width = source.Width;
            if (source.Height) height = source.Height;
            if (source.MediaStreams) {
                const videoStream = source.MediaStreams.find((s) => s.Type === 'Video');
                if (videoStream) {
                    if (videoStream.Width) width = videoStream.Width;
                    if (videoStream.Height) height = videoStream.Height;

                    // Capture top-level item range attributes
                    const itemRange = `${item.VideoRange || ''} ${item.VideoRangeType || ''}`;

                    // Capture detailed video stream range and codec attributes
                    const videoRange = videoStream.VideoRange || '';
                    const videoRangeType = videoStream.VideoRangeType || '';
                    const profile = videoStream.Profile || '';
                    const title = videoStream.Title || videoStream.DisplayTitle || '';
                    const codec = videoStream.Codec || '';

                    // Build a unified inspection string across all item and stream metadata fields
                    const checkString =
                        `${itemRange} ${videoRange} ${videoRangeType} ${profile} ${title} ${codec}`.toLowerCase();

                    /*
                     * 1. Detect HDR10+ specific signaling
                     * Checks for 'hdr10plus', 'hdr10+', 'hdr10p', or Dolby Vision hybrid 'doviwithhdr10plus'
                     */
                    if (
                        checkString.includes('hdr10plus') ||
                        checkString.includes('hdr10+') ||
                        checkString.includes('hdr10p') ||
                        checkString.includes('doviwithhdr10plus') ||
                        checkString.includes('doviwithelhdr10plus')
                    ) {
                        isHdr10Plus = true;
                    }

                    /*
                     * 2. Detect standard HDR / HDR10 signaling
                     */
                    if (checkString.includes('hdr')) {
                        isHdr = true;
                    }

                    /*
                     * 3. Detect Dolby Vision (DoVi) signaling
                     */
                    if (
                        checkString.includes('dovi') ||
                        checkString.includes('dolby vision') ||
                        codec.toLowerCase().startsWith('dv')
                    ) {
                        isDovi = true;
                    }
                }
            }
        }

        if (width || height) {
            let resolutionLabel = '';
            const maxDim = Math.max(width || 0, height || 0);
            const minDim = Math.min(width || 0, height || 0);

            /*
             * Classify resolution using relaxed boundaries to account for widescreen cropping
             */
            if (maxDim >= 3000 || minDim >= 2000) {
                resolutionLabel = '4K';
            } else if (maxDim >= 1600 || minDim >= 900) {
                resolutionLabel = '1080p';
            } else if (maxDim >= 1000 || minDim >= 600) {
                resolutionLabel = '720p';
            } else if (maxDim > 0) {
                resolutionLabel = 'SD';
            }

            /*
             * Determine dynamic range label prioritization based on target OS platform:
             *
             * On Samsung Tizen TVs, Dolby Vision hardware decoders do not exist.
             * Tizen AVPlay renders the fallback layer (HDR10 or HDR10+) natively.
             * Therefore, when running on Tizen (platformInfo.isTizen), we prioritize HDR10+ / HDR
             * over DV so the quality badge accurately reflects what the TV actually renders.
             *
             * On non-Tizen platforms (e.g. webOS / Web), DV is prioritized as the top tier.
             */
            let rangeLabel = '';
            if (platformInfo.isTizen) {
                if (isHdr10Plus) {
                    rangeLabel = 'HDR10+';
                } else if (isHdr) {
                    rangeLabel = 'HDR';
                } else if (isDovi) {
                    rangeLabel = 'DV';
                }
            } else {
                if (isDovi) {
                    rangeLabel = 'DV';
                } else if (isHdr10Plus) {
                    rangeLabel = 'HDR10+';
                } else if (isHdr) {
                    rangeLabel = 'HDR';
                }
            }

            if (rangeLabel) {
                resolutionLabel = resolutionLabel ? `${resolutionLabel} ${rangeLabel}` : rangeLabel;
            }

            if (resolutionLabel) {
                return `<div class="quality-badge">${resolutionLabel}</div>`;
            }
        }
        return '';
    }

    /**
     * ========================================================================
     * On-Artwork Rating Badge Eligibility
     * ========================================================================
     * Items without a conventional score (live TV, discovery placeholders,
     * people, genre/studio cards) are excluded so card artwork stays clean
     * and no misleading rating is ever displayed.
     * ========================================================================
     * @param {Object} item - Jellyfin media item
     * @returns {boolean} True when the item can carry a rating badge
     */
    static isRatingEligible(item) {
        if (!item || !item.Id) return false;
        if (item._isGenreCard || item._isStudioCard || item._isNetworkCard || item._hideCardLabels) return false;
        if (item.Type === 'TvChannel' || item.Type === 'Program') return false;

        const type = item.Type || (item.MediaType === 'Video' ? 'Video' : '');
        return (
            type === 'Movie' ||
            type === 'Series' ||
            type === 'Episode' ||
            type === 'Season' ||
            type === 'Video' ||
            type === 'MusicVideo' ||
            type === 'BoxSet'
        );
    }

    /**
     * Generate the on-artwork rating badge HTML for a media card.
     *
     * Synchronous sources only (Jellyfin CommunityRating / CriticRating).
     * MDBList providers are resolved asynchronously in a later phase and will
     * patch this same placeholder in place, so the emitted markup is kept
     * stable and CardRenderer._htmlCache remains valid when a score arrives.
     *
     * @param {Object} item - Jellyfin media item
     * @param {Object} [options={}] - Render options
     * @returns {string} Badge markup string or empty string
     */
    static getCardRatingBadgeHtml(item, options = {}) {
        const prefs = CardRenderer._getPrefs();
        if (!prefs.cardRatingsEnabled) return '';
        // List view already renders .card-meta-score inside the meta row.
        if (options.showMeta) return '';
        if (!CardRenderer.isRatingEligible(item)) return '';
        if (!shouldShowScore(item)) return '';

        const source = prefs.cardRatingSource === 'critic' ? 'critic' : 'community';
        const iconMode = prefs.cardRatingIcon || 'star';
        const raw = source === 'critic' ? item.CriticRating : item.CommunityRating;
        const value = typeof raw === 'string' ? parseFloat(raw) : raw;
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '';

        const text = source === 'critic' ? `${Math.round(value)}%` : value.toFixed(1);
        const tooltip =
            source === 'critic'
                ? `${i18n.t('CardRatingCritic')}: ${text}`
                : `${i18n.t('CardRatingCommunity')}: ${text}`;

        // 'none' omits the glyph entirely; 'source' picks the provider icon
        // (tomato for critic, star for community); 'star' is the free default.
        let iconHtml = '';
        if (iconMode !== 'none') {
            iconHtml =
                source === 'critic' && iconMode === 'source'
                    ? detailsIcons.rottenTomatoesFresh
                    : detailsIcons.ratingStar;
        }

        return `
            <div class="card-rating-badge card-rating-badge--${source}" data-rating-for="${item.Id}" data-rating-source="${source}" data-rating-state="ready" title="${escapeHtml(tooltip)}">
                ${iconHtml}<span class="card-rating-value">${text}</span>
            </div>
        `;
    }

    /**
     * Generate Anime Marker and Audio Badges HTML for a media card item.
     * Evaluates content classification (Filler, Mixed, Recap) and
     * audio language tracks (Subbed, Dubbed, Subbed/Dubbed).
     *
     * @param {Object} item - Jellyfin item (Episode or Movie)
     * @param {Object} [options={}] - Optional marker options
     * @returns {string} HTML string of rendered badges
     */
    static getAnimeBadgeHtml(item, options = {}) {
        if (!item) return '';

        // --------------------------------------------------------------------
        // Evaluate User Settings: Anime Content Badges & Audio Badges
        // --------------------------------------------------------------------
        // Both settings default to disabled; check explicit user preferences.
        // --------------------------------------------------------------------
        const showContent =
            storage.getItem('pref:showAnimeContentBadges') === 'true' ||
            (storage.getItem('pref:showAnimeContentBadges') === null &&
                storage.getItem('pref:showAnimeMarkers') === 'true');
        const showAudio =
            storage.getItem('pref:showAudioBadges') === 'true' ||
            (storage.getItem('pref:showAudioBadges') === null && storage.getItem('pref:showAnimeMarkers') === 'true');

        if (!showContent && !showAudio) return '';

        // Badges are relevant for episodes and movies
        if (item.Type !== 'Episode' && item.Type !== 'Movie') {
            return '';
        }

        let seriesMarkers = options.seriesMarkers;
        if (!seriesMarkers && item.SeriesId) {
            seriesMarkers = animeMarkerService.getCachedSeriesMarkers(item.SeriesId);
            // If markers are not yet in memory, trigger a background fetch so subsequent
            // renders or page navigations have immediate access to content classifications
            if (!seriesMarkers) {
                animeMarkerService.fetchSeriesMarkers(item.SeriesId).catch(() => {});
            }
        }

        // Fast guard: ensure media is verified as anime before attempting badge resolution
        if (!animeMarkerService.isAnime(item, seriesMarkers, options)) {
            return '';
        }

        const pills = animeMarkerService.getEpisodePills(item, seriesMarkers, {
            ...options,
            showContentBadges: showContent,
            showAudioBadges: showAudio
        });
        if (!pills || pills.length === 0) return '';

        return animeMarkerService.renderPillsHtml(pills, {
            compact: true,
            className: 'card-anime-pills'
        });
    }

    /**
     * Create HTML string for a media card
     * @param {Object} item - The Jellyfin item object
     * @param {Object} options - Rendering options
     * @param {boolean} [options.isLandscape=false] - Force landscape layout
     * @param {string} [options.type='poster'] - 'poster', 'landscape', 'square', 'episode', 'episode-primary', 'person', 'season', 'resume'
     * @returns {string} HTML string
     */
    static createCardHtml(item, options = {}) {
        const { isLandscape = false, type = 'poster', contextType = null, isGrid = false, cardWidth = null } = options;

        const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows') || 'classic';
        const isModern = mediaLayout === 'modern';
        const isExpanded = mediaLayout === 'expanded';
        const isModernPosters = mediaLayout === 'modern-posters';
        const isExpanding = mediaLayout === 'expanding';

        const prefs = CardRenderer._getPrefs();
        const libraryThumbMode = prefs.libraryThumbMode;
        const isDynamicThumb = (type === 'library' && libraryThumbMode !== 'off') || Boolean(item._dynamicThumbUrl);
        const preferBackdrops = prefs.preferBackdrops;

        // ------------------------------------------------------------------
        // HTML OUTPUT CACHE
        // ------------------------------------------------------------------
        // If the rendering context (options that affect HTML output) has not
        // changed, return the cached HTML for this item — skipping image URL
        // resolution, BlurHash lookup, quality badge iteration, and string
        // building. Cache key incorporates every option that changes output.
        // ------------------------------------------------------------------
        // Evaluate BlurHash disable flags for cache invalidation
        // Ensures that whenever user flips global or library blurhash toggles, cached cards flush immediately
        const isGlobalBlurHashDisabled = prefs.globalBlurHashDisabled;
        const isLibraryBlurHashDisabledPref = prefs.libraryBlurHashDisabled;

        // Incorporate every layout, dimension, and performance preference into the cache key.
        // markupKey adds the card settings not spelled out here (favorite and quality
        // badges, anime/audio markers, progress bar, counts...): without them, turning on
        // Show Favorite Badges showed no heart until something else cleared the cache
        const cacheKey = `${mediaLayout}|${isLandscape}|${type}|${contextType}|${isGrid}|${cardWidth}|${options.showMeta}|${item._dynamicThumbUrl || ''}|${libraryThumbMode}|${prefs.hideLibraryLabels}|${prefs.cardLabelStyle}|${preferBackdrops}|${isGlobalBlurHashDisabled}|${isLibraryBlurHashDisabledPref}|${prefs.markupKey}`;
        if (CardRenderer._htmlCacheKey !== cacheKey) {
            CardRenderer._htmlCache.clear();
            CardRenderer._htmlCacheKey = cacheKey;
        }

        CardRenderer._initMarkerListener();
        const itemId = item.Id;

        // Cache media item reference to support dynamic background badge updates
        if (item && itemId) {
            // Maintain bounded capacity via FIFO eviction
            if (CardRenderer._itemCache.size >= CardRenderer._MAX_ITEM_CACHE_CAPACITY) {
                const oldestKey = CardRenderer._itemCache.keys().next().value;
                CardRenderer._itemCache.delete(oldestKey);
            }
            const normalizedEpId = animeMarkerService.normalizeId(itemId);
            CardRenderer._itemCache.set(normalizedEpId, item);
            if (itemId !== normalizedEpId) {
                CardRenderer._itemCache.set(itemId, item);
            }
        }

        // Incorporate marker state into the item cache key to prevent stale renders
        // when series markers finish resolving asynchronously in the background
        const seriesMarkers =
            options.seriesMarkers || (item.SeriesId ? animeMarkerService.getCachedSeriesMarkers(item.SeriesId) : null);
        const markerCount = seriesMarkers?.episodes ? Object.keys(seriesMarkers.episodes).length : '0';
        const isAnimeFlag = seriesMarkers ? (seriesMarkers.matched || seriesMarkers.isAnime ? '1' : '0') : '0';
        const itemCacheKey = `${itemId}:${markerCount}:${isAnimeFlag}`;
        // A card with a running Seerr download must not be served from (or stored in)
        // the HTML cache, otherwise the spinner would outlive the download.
        const hasSeerrDownloads = Array.isArray(item._downloads) && item._downloads.length > 0;
        const cached = hasSeerrDownloads ? undefined : CardRenderer._htmlCache.get(itemCacheKey);
        if (cached !== undefined) return cached;

        let imageUrl = '';
        let imageInnerHtml = '';

        // Captures which image type+tag was resolved for BlurHash lookup
        let resolvedImageType = '';
        let resolvedImageTag = '';

        const _imgUrl = (id, imageType, getUrlOptions = {}) => {
            resolvedImageType = imageType;
            resolvedImageTag = getUrlOptions.tag || '';
            if (cardWidth) {
                const scaleFactor = imageService.getPresetScale();
                if (scaleFactor !== null) {
                    getUrlOptions = { ...getUrlOptions, maxWidth: Math.round(cardWidth * scaleFactor) };
                }
            }
            /*
             * Bound the decoded texture on both axes. Square slots (music albums,
             * artists, and expanded person cards) are 1:1, poster slots are 2:3,
             * and landscape slots are 16:9. Deriving maxHeight from the final
             * width (after any dynamic cardWidth override above) stops the server
             * from delivering taller sources than the card can display.
             */
            if (!getUrlOptions.maxHeight && getUrlOptions.maxWidth) {
                const isSquareSlot =
                    type === 'square' || type === 'artist' || (isExpanded && type === 'person');
                const aspectRatio = imageType === 'Primary' ? (isSquareSlot ? 1 : 1.5) : 9 / 16;
                getUrlOptions = {
                    ...getUrlOptions,
                    maxHeight: Math.round(getUrlOptions.maxWidth * aspectRatio)
                };
            }
            return api.getImageUrl(id, imageType, getUrlOptions);
        };

        // --- 1. Image Resolution Strategy ---
        // By default, we expect an image. We DO NOT render the fallback DOM yet to save memory.
        imageInnerHtml = '';

        // Poster supplied verbatim by an external provider. Same idea as
        // _dynamicThumbUrl below: skip Jellyfin URL building, which is
        // meaningless for a remote item.
        if (item._imageUrl) {
            imageUrl = item._imageUrl;
        } else if (type === 'person') {
            const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
            const isArtist = item.Type === 'MusicArtist' || item.Type === 'Artist';

            // In Expanded Posters layout, person/cast/guest star cards use square (1:1) aspect ratio.
            // In Modern Posters layout, cast/crew/guests use portrait posters (2:3).
            if (primaryTag || (itemId && isArtist)) {
                // Sizing parameters: fetch square preset only when in expanded layout
                const params = imageService.getParams(isExpanded ? 'square' : 'poster', contextType);
                imageUrl = _imgUrl(itemId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    ...(primaryTag ? { tag: primaryTag } : {})
                });
            }
        } else if (type === 'episode-primary') {
            // Force Episode Primary Image (for Person Page grid)
            const params = imageService.getParams('card-backdrop', contextType);
            if (item.ImageTags?.Primary) {
                imageUrl = _imgUrl(itemId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Primary
                });
            } else if (item.ParentThumbItemId && item.ParentThumbImageTag) {
                // Fallback to season thumb
                imageUrl = _imgUrl(item.ParentThumbItemId, 'Thumb', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ParentThumbImageTag
                });
            } else if (item.SeriesThumbImageTag && item.SeriesId) {
                // Fallback to series thumb
                imageUrl = _imgUrl(item.SeriesId, 'Thumb', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.SeriesThumbImageTag
                });
            } else if (item.SeriesId) {
                // Final Fallback: Series Primary if nothing else (only if SeriesId exists)
                const seriesParams = imageService.getParams('poster', contextType); // Series primary is usually a poster
                imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                    maxWidth: seriesParams.maxWidth,
                    quality: seriesParams.quality
                });
            }
        } else if (type === 'banner') {
            // Banner Optimization: Look for horizontal branding first
            const params = imageService.getParams('banner', contextType);

            // Priority: Banner -> Backdrop -> Thumb -> Primary
            if (item.ImageTags && item.ImageTags.Banner) {
                imageUrl = _imgUrl(itemId, 'Banner', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Banner
                });
            } else if (item.BackdropImageTags && item.BackdropImageTags.length > 0) {
                imageUrl = _imgUrl(itemId, 'Backdrop', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.BackdropImageTags[0]
                });
            } else if (item.ImageTags && item.ImageTags.Thumb) {
                imageUrl = _imgUrl(itemId, 'Thumb', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Thumb
                });
            } else if (item.ImageTags && item.ImageTags.Primary) {
                // Last Resort: Poster (will be object-fit: cover in CSS to fill gaps)
                imageUrl = _imgUrl(itemId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Primary
                });
            }
        } else if (
            isExpanded &&
            !isGrid &&
            !isLandscape &&
            (type === 'poster' || type === 'movie' || type === 'series' || type === 'season')
        ) {
            // =================================================================
            // 💎 Expanded Posters Layout (Ultra-Lightweight Static Widescreen)
            // =================================================================
            // Directly resolve widescreen 16:9 thumb or backdrop images.
            // Priority follows user preference:
            // Default: Thumb -> Backdrop -> Parent/Series Backdrop -> Primary Poster
            // When 'pref:preferBackdropsOverThumbs' is enabled: Backdrop -> Parent/Series Backdrop -> Thumb -> Primary Poster
            // =================================================================
            const params = imageService.getParams('expanded-poster', contextType);
            const hasThumb = item.ImageTags && item.ImageTags.Thumb;
            const hasBackdrop = item.BackdropImageTags && item.BackdropImageTags.length > 0;
            const hasParentBackdrop = item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0;
            const hasSeriesBackdrop =
                item.SeriesId && item.SeriesBackdropImageTags && item.SeriesBackdropImageTags.length > 0;

            const resolveThumb = () => {
                if (hasThumb) {
                    return _imgUrl(itemId, 'Thumb', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Thumb
                    });
                }
                return '';
            };

            const resolveBackdrop = () => {
                if (hasBackdrop) {
                    return _imgUrl(itemId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.BackdropImageTags[0]
                    });
                } else if (hasParentBackdrop) {
                    return _imgUrl(item.ParentBackdropItemId || item.SeriesId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ParentBackdropImageTags[0]
                    });
                } else if (hasSeriesBackdrop) {
                    return _imgUrl(item.SeriesId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.SeriesBackdropImageTags[0]
                    });
                }
                return '';
            };

            if (preferBackdrops) {
                imageUrl = resolveBackdrop() || resolveThumb();
            } else {
                imageUrl = resolveThumb() || resolveBackdrop();
            }

            if (!imageUrl && item.ImageTags && item.ImageTags.Primary) {
                // High-res primary poster fallback (cropped horizontally with object-fit: cover)
                imageUrl = _imgUrl(itemId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Primary
                });
            }
        } else if (isLandscape) {
            // Landscape (Thumb/Backdrop) Preference
            //
            // PERFORMANCE: Use 'card-backdrop' instead of 'backdrop' for card-sized images.
            // A landscape card slot is 400px wide — requesting a full 'backdrop' image
            // (1080px at medium quality) is a 3× scale overshoot that wastes network
            // bandwidth, JPEG decode time, and GPU texture memory on Tizen hardware.
            // 'card-backdrop' caps the request at the card's actual rendered size.
            const params = imageService.getParams('card-backdrop', contextType);

            if (item.Type === 'Episode') {
                /*
                 * ====================================================================
                 * Episode Image Resolution Strategy (Landscape Media Rows)
                 * ====================================================================
                 * Handles artwork lookup for episode cards rendered in widescreen 16:9
                 * horizontal rows (such as Continue Watching, Next Up, and latest items).
                 *
                 * Artwork Selection Hierarchy:
                 * 1. Episode Primary Screenshot (skipped when spoiler prevention is on)
                 * 2. Series Landscape Thumb (16:9 widescreen logo artwork)
                 * 3. Season Landscape Thumb (Parent season artwork)
                 * 4. Episode Backdrop (item-level background art)
                 * 5. Season Backdrop (Parent season backdrop)
                 * 6. Series Backdrop (Show-level background art)
                 * 7. Series Primary Poster (spoiler-free preferred poster artwork)
                 * 8. Episode Primary Screenshot (fallback when no series art is found)
                 * 9. Ultimate Fallback: Series Primary Poster (center-cropped via CSS)
                 * ====================================================================
                 */

                // Retrieve user spoiler prevention preference (default: hide episode thumbnails)
                const preferEpisodeImages = prefs.preferEpisodeImages;
                const isSpoilerFree = !preferEpisodeImages && ['nextUp', 'upcoming', 'resume'].includes(contextType);

                // Availability checks across all possible artwork tiers
                const hasEpisodePrimary = Boolean(item.ImageTags && item.ImageTags.Primary);
                const hasSeriesThumb = Boolean(item.SeriesThumbImageTag && item.SeriesId);
                const hasParentThumb = Boolean(item.ParentThumbItemId && item.ParentThumbImageTag);

                // Ensure backdrop image arrays are populated before generating URLs to prevent 404 network errors
                const hasBackdrop = Boolean(item.BackdropImageTags && item.BackdropImageTags.length > 0);
                const hasParentBackdrop = Boolean(
                    (item.ParentBackdropItemId || item.SeriesId) &&
                    item.ParentBackdropImageTags &&
                    item.ParentBackdropImageTags.length > 0
                );
                const hasSeriesBackdrop = Boolean(
                    item.SeriesId && item.SeriesBackdropImageTags && item.SeriesBackdropImageTags.length > 0
                );

                // Check for available series-level primary poster
                const hasSeriesPrimary = Boolean(item.SeriesId && item.SeriesPrimaryImageTag);

                // Priority 1: When spoiler prevention is inactive, prefer episode thumbnail still
                if (!isSpoilerFree && hasEpisodePrimary) {
                    imageUrl = _imgUrl(itemId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Primary
                    });
                }
                // Priority 2: Dedicated widescreen 16:9 series thumbnail
                else if (hasSeriesThumb) {
                    imageUrl = _imgUrl(item.SeriesId, 'Thumb', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.SeriesThumbImageTag
                    });
                }
                // Priority 3: Dedicated season widescreen 16:9 thumbnail
                else if (hasParentThumb) {
                    imageUrl = _imgUrl(item.ParentThumbItemId, 'Thumb', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ParentThumbImageTag
                    });
                }
                // Priority 4: High-resolution widescreen backdrops (Episode level)
                else if (hasBackdrop) {
                    imageUrl = _imgUrl(itemId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.BackdropImageTags[0]
                    });
                }
                // Priority 5: Parent season backdrop (verified tag existence avoids broken requests)
                else if (hasParentBackdrop) {
                    imageUrl = _imgUrl(item.ParentBackdropItemId || item.SeriesId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ParentBackdropImageTags[0]
                    });
                }
                // Priority 6: Parent series backdrop (verified tag existence avoids broken requests)
                else if (hasSeriesBackdrop) {
                    imageUrl = _imgUrl(item.SeriesId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.SeriesBackdropImageTags[0]
                    });
                }
                // Priority 7: Spoiler-free mode prefers Series Primary Poster over revealing screenshots
                else if (isSpoilerFree && hasSeriesPrimary) {
                    imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.SeriesPrimaryImageTag
                    });
                }
                // Priority 8: Episode primary screenshot fallback if spoiler-free had no show artwork
                else if (hasEpisodePrimary) {
                    imageUrl = _imgUrl(itemId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Primary
                    });
                }
                // Priority 9: Ultimate Fallback — Parent Series Primary Poster
                // Cropped horizontally with object-fit: cover in CSS to fill landscape card bounds
                else if (item.SeriesId) {
                    imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        ...(item.SeriesPrimaryImageTag ? { tag: item.SeriesPrimaryImageTag } : {})
                    });
                }
            } else if (type === 'library') {
                // Dynamic Library Thumbs (from HomePage pre-fetch)
                if (item._dynamicThumbUrl) {
                    imageUrl = item._dynamicThumbUrl;
                }
                // Native Jellyfin Libraries: Primary -> Thumb -> Backdrop
                else if (item.ImageTags?.Primary) {
                    imageUrl = _imgUrl(itemId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Primary
                    });
                } else if (item.ImageTags?.Thumb) {
                    imageUrl = _imgUrl(itemId, 'Thumb', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Thumb
                    });
                } else if (item.BackdropImageTags && item.BackdropImageTags.length > 0) {
                    imageUrl = _imgUrl(itemId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality
                    });
                }

                // Centered overlay label + tint on the card image:
                // Only for dynamic library thumbs (pre-fetched collage thumbs).
                // For native Jellyfin artwork in all layouts (including Modern expanding), artwork is kept clean without overlay text and tint.
                if (isDynamicThumb) {
                    imageInnerHtml = `
                        <div class="card-overlay-tint"></div>
                        <div class="card-overlay-label">${i18n.ensureBiDi(item.Name)}</div>
                    `;
                }
            } else {
                // Playlist/Collection Dynamic Thumb (pre-fetched from inner items)
                if (item._dynamicThumbUrl && (item.Type === 'Playlist' || item.Type === 'BoxSet')) {
                    imageUrl = item._dynamicThumbUrl;
                }
                // Movies/Series Landscape: Thumb -> Backdrop -> Primary
                else if (item.ImageTags?.Thumb) {
                    imageUrl = _imgUrl(itemId, 'Thumb', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Thumb
                    });
                } else if (item.BackdropImageTags && item.BackdropImageTags.length > 0) {
                    imageUrl = _imgUrl(itemId, 'Backdrop', {
                        maxWidth: params.maxWidth,
                        quality: params.quality
                    });
                } else if (item.ImageTags?.Primary) {
                    imageUrl = _imgUrl(itemId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Primary
                    });
                }
            }
        } else if (item.Type === 'TvChannel') {
            // Live TV Channel: Primary (Logo) -> Thumb
            const params = imageService.getParams('square', contextType); // Channels are usually square logos
            if (item.ImageTags && item.ImageTags.Primary) {
                imageUrl = _imgUrl(itemId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Primary
                });
            }
        } else if (item.Type === 'Program') {
            // Live TV Program: Primary (usually backdrop) -> Channel Primary (Logo)
            const params = isLandscape
                ? imageService.getParams('card-backdrop', contextType)
                : imageService.getParams('poster', contextType);
            if (item.ImageTags && item.ImageTags.Primary) {
                imageUrl = _imgUrl(itemId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    tag: item.ImageTags.Primary
                });
            } else if (item.ChannelPrimaryImageTag && item.ChannelId) {
                // Use Channel Logo as fallback
                const logoParams = imageService.getParams('square', contextType);
                imageUrl = _imgUrl(item.ChannelId, 'Primary', {
                    maxWidth: logoParams.maxWidth,
                    quality: logoParams.quality,
                    tag: item.ChannelPrimaryImageTag
                });
            }
        } else {
            // Portrait (Poster) Preference
            if (type === 'season' || item.Type === 'Season') {
                // Season: Own Primary -> Series Primary
                const params = imageService.getParams('poster', contextType);
                if (item.ImageTags && item.ImageTags.Primary) {
                    imageUrl = _imgUrl(itemId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Primary
                    });
                } else if (item.SeriesPrimaryImageTag) {
                    imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.SeriesPrimaryImageTag
                    });
                } else if (item.SeriesId) {
                    // Fallback without tag
                    imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality
                    });
                }
            } else if (type === 'resume') {
                // Resume cards
                const params = imageService.getParams('thumb', contextType);

                // Spoiler Prevention for Episodes
                const preferEpisodeImages = prefs.preferEpisodeImages;
                if (!preferEpisodeImages && item.Type === 'Episode' && item.SeriesId) {
                    // Prefer Series Primary/Thumb for Resume episodes to avoid spoilers
                    if (item.SeriesPrimaryImageTag) {
                        imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                            maxWidth: params.maxWidth,
                            quality: params.quality,
                            tag: item.SeriesPrimaryImageTag
                        });
                    } else if (item.SeriesThumbImageTag) {
                        imageUrl = _imgUrl(item.SeriesId, 'Thumb', {
                            maxWidth: params.maxWidth,
                            quality: params.quality,
                            tag: item.SeriesThumbImageTag
                        });
                    } else {
                        // Fallback
                        imageUrl = _imgUrl(itemId, 'Primary', {
                            maxWidth: params.maxWidth,
                            quality: params.quality,
                            tag: item.ImageTags.Primary
                        });
                    }
                } else {
                    imageUrl = _imgUrl(itemId, 'Primary', {
                        maxWidth: params.maxWidth,
                        quality: params.quality,
                        tag: item.ImageTags.Primary
                    });
                }
            } else if (item.Type === 'Episode' && item.SeriesId) {
                // Episode as Poster: Resolve parent series primary poster artwork
                const params = imageService.getParams('poster', contextType);
                imageUrl = _imgUrl(item.SeriesId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    ...(item.SeriesPrimaryImageTag ? { tag: item.SeriesPrimaryImageTag } : {})
                });
            } else if (
                type === 'small-poster' ||
                item.ImageTags?.Primary ||
                item.AlbumPrimaryImageTag ||
                (itemId &&
                    (item.Type === 'MusicArtist' ||
                        item.Type === 'Artist' ||
                        item.Type === 'MusicAlbum' ||
                        item.Type === 'Audio'))
            ) {
                // Standard Item (allow ID fallback for Music items where stubs are common)
                const params = imageService.getParams(
                    type === 'small-poster' || type === 'square' || type === 'artist' ? type : 'poster',
                    contextType
                );

                let targetId = itemId;
                let targetTag = item.ImageTags?.Primary;

                // If it's an Audio track without own art, fallback to Album art
                if (item.Type === 'Audio' && item.AlbumId && !targetTag) {
                    targetId = item.AlbumId;
                    targetTag = item.AlbumPrimaryImageTag;
                }

                imageUrl = _imgUrl(targetId, 'Primary', {
                    maxWidth: params.maxWidth,
                    quality: params.quality,
                    ...(targetTag ? { tag: targetTag } : {})
                });
            }
        }
        // =====================================================================
        // BlurHash Resolution Strategy
        // =====================================================================
        // We look up the BlurHash in three tiers, from most to least specific:
        //
        // 1. Exact Match:  type + tag captured by the spy (e.g. Primary + "abc123")
        // 2. Type Match:   the spy resolved an image type but the tag was absent
        //                  (happens with fallback URLs like series Backdrop without
        //                  an explicit tag). Grab any available hash for that type.
        // 3. Primary Fallback: grab the first Primary hash as a last resort.
        // =====================================================================
        let blurHash = '';

        // Tier 1: Exact image type + tag match
        if (resolvedImageType && resolvedImageTag) {
            blurHash = item.ImageBlurHashes?.[resolvedImageType]?.[resolvedImageTag] || '';
        }

        // Tier 2: Image type matched but no tag — grab any hash for that type
        if (!blurHash && resolvedImageType && item.ImageBlurHashes?.[resolvedImageType]) {
            const typeHashes = item.ImageBlurHashes[resolvedImageType];
            const keys = Object.keys(typeHashes);
            if (keys.length > 0) {
                blurHash = typeHashes[keys[0]];
            }
        }

        // Tier 3: Absolute fallback to Primary hash (last resort, may not match)
        if (!blurHash && item.ImageBlurHashes?.Primary) {
            const keys = Object.keys(item.ImageBlurHashes.Primary);
            if (keys.length > 0) {
                blurHash = item.ImageBlurHashes.Primary[keys[0]];
            }
        }

        // --- 1.5 Premium Fallbacks & Modern Shadow ---
        if (!imageUrl) {
            imageInnerHtml = CardRenderer.getFallbackHtml(item, isLandscape, {
                hideInitials: type === 'library',
                isLibrary: type === 'library'
            });
        } else if (item._isGenreCard) {
            imageInnerHtml = `
                <div class="card-overlay-tint"></div>
                <div class="card-overlay-label">${i18n.ensureBiDi(item.Name)}</div>
            `;
        } else if (isExpanding && !isGrid && (type !== 'library' || isDynamicThumb)) {
            // Expanding horizontal cards get a shadow tint to ensure inside title readability.
            // We bypass this for grid-based cards and native library cards to keep their artwork fully bright and clear.
            imageInnerHtml = `<div class="card-image-tint"></div>${imageInnerHtml}`;
        }

        // --- 2. Overlays (Progress & Badges) ---

        // ====================================================================
        // --- Resume Playback Progress Bar ---
        // ====================================================================
        // Renders the playback progress indicator along the bottom of the card artwork.
        // Controlled by user preference 'pref:hideProgressBar' (defaults to shown/false).
        // --------------------------------------------------------------------
        // Progress bars are strictly intended for playable media in active progress:
        // - In-progress movies and episodes (e.g. paused midway).
        // - Excludes container types (Series, Seasons, BoxSets, Playlists, Folders)
        //   which may carry aggregate watched episode statistics in PlayedPercentage.
        // - Excludes completed items (UserData.Played === true or progress >= 100%).
        // ====================================================================
        let progressHtml = '';
        const hideProgressBar = prefs.hideProgressBar;

        // --------------------------------------------------------------------
        // Playable Media Validation
        // --------------------------------------------------------------------
        // Container items (series, seasons, box sets, folders) do not possess a
        // single playback timeline. We restrict progress bar rendering to individual
        // episodic or standalone video entities.
        // --------------------------------------------------------------------
        const isPlayableMedia =
            item &&
            !item.IsFolder &&
            (item.Type === 'Episode' ||
                item.Type === 'Movie' ||
                item.Type === 'Video' ||
                item.Type === 'MusicVideo' ||
                item.Type === 'Trailer' ||
                item.Type === 'Recording' ||
                (!item.Type && item.MediaType === 'Video'));

        // --------------------------------------------------------------------
        // Playback Position Metadata Detection
        // --------------------------------------------------------------------
        // Detect either exact playback ticks with total duration or a reported
        // playback percentage from server UserData.
        // --------------------------------------------------------------------
        const hasPlaybackTicks = Boolean(item?.UserData?.PlaybackPositionTicks && item?.RunTimeTicks);
        const hasPlayedPercentage = item?.UserData?.PlayedPercentage != null && item.UserData.PlayedPercentage > 0;

        if (
            !hideProgressBar &&
            isPlayableMedia &&
            !CardRenderer.isGame(item) &&
            (hasPlaybackTicks || hasPlayedPercentage)
        ) {
            // -----------------------------------------------------------------
            // Percentage Calculation & Completed State Evaluation
            // -----------------------------------------------------------------
            // Calculate playback percentage completed. When playback ticks exist,
            // compute the exact mathematical ratio against total runtime.
            // -----------------------------------------------------------------
            const rawProgress = hasPlaybackTicks
                ? (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100
                : item.UserData.PlayedPercentage;

            // An item is considered completed if flagged as Played in UserData
            // or if the calculated progress rounds to 100% or greater.
            const isCompleted = Boolean(item.UserData?.Played) || Math.round(rawProgress) >= 100;

            // Only mount the progress bar if the item is genuinely in progress (< 100% and unplayed)
            if (!isCompleted && rawProgress > 0) {
                const progress = Math.min(Math.max(Math.round(rawProgress), 1), 99);
                progressHtml = `
                    <div class="card-progress-container">
                        <progress class="card-progress" value="${progress}" max="100"></progress>
                    </div>
                `;
            }
        }

        // ====================================================================
        // --- 1. Top-Right Badges: Unplayed Episodes Count ---
        // ====================================================================
        // Generates the circular unplayed badge positioned on the top-right of series/season cards.
        // Can be disabled via user preferences ('pref:hideEpisodeCounts').
        let unplayedCountBadgeHtml = '';
        const hideEpisodeCounts = prefs.hideEpisodeCounts;
        if (!hideEpisodeCounts && item.UserData && item.UserData.UnplayedItemCount > 0) {
            unplayedCountBadgeHtml = `<div class="count-badge unplayed-count-badge">${item.UserData.UnplayedItemCount}</div>`;
        }

        // ====================================================================
        // --- 2. Bottom-Left Badges: Media Source Versions Count ---
        // ====================================================================
        // Displays the number of available video streams or multi-version releases (e.g. 4K, 1080p, cuts).
        // Unified position: bottom-left corner of the card artwork.
        let versionCountBadgeHtml = '';
        const showMediaSourceCounts = prefs.showMediaSourceCounts;
        if (showMediaSourceCounts && item.MediaSourceCount > 1) {
            versionCountBadgeHtml = `<div class="version-badge media-source-count-badge">${item.MediaSourceCount}</div>`;
        }

        // ====================================================================
        // --- 3. Bottom-Left Badges: Favorite Indicator ---
        // ====================================================================
        // Displays a heart badge when an item is marked as favorite in Jellyfin.
        // Sits at the bottom-left corner, positioned next to version count if versions are present.
        const favoriteBadgeHtml = CardRenderer.getFavoriteBadgeHtml(item);

        // Played Badge (Check Mark)
        const playedBadgeHtml = CardRenderer.getPlayedBadgeHtml(item);

        // Video Badge (Center Play Icon)
        let videoBadgeHtml = '';
        if (item.Type === 'Video') {
            videoBadgeHtml = `
                <div class="video-badge">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                        <polygon points="5 3 19 12 5 21 5 3"/>
                    </svg>
                </div>
            `;
        }

        // Season/Episode Badge (for Series/Episodes)
        let episodeBadgeHtml = '';

        // -------------------------------------------------------------
        // Retrieve Episode & Season Badge preferences from local storage.
        // Episode badges default to true, Season badges default to false (off).
        // -------------------------------------------------------------
        const useEpisodeBadges = prefs.useEpisodeBadges;
        const useSeasonBadges = prefs.useSeasonBadges;

        // -------------------------------------------------------------
        // Check item type and build appropriate badge markup if allowed.
        // For recently added cards, episode identifiers are rendered in the subtitle line,
        // so we suppress the badge overlay to maintain a clean card presentation.
        // -------------------------------------------------------------
        if (item.Type === 'Episode' && item.IndexNumber !== undefined && useEpisodeBadges && contextType !== 'latest') {
            const s = (item.ParentIndexNumber || 0).toString().padStart(2, '0');
            const e = (item.IndexNumber || 0).toString().padStart(2, '0');
            episodeBadgeHtml = `<div class="episode-badge">S${s}E${e}</div>`;
        } else if (item.Type === 'Season' && item.IndexNumber !== undefined && useSeasonBadges) {
            episodeBadgeHtml = `<div class="episode-badge">Season ${item.IndexNumber}</div>`;
        }

        // Quality Badge (Resolution/HDR)
        const qualityBadgeHtml = CardRenderer.getQualityBadgeHtml(item);

        let seerrTypeBadgeHtml = '';
        let seerrBadgeHtml = '';

        const isSeerrItem =
            !item._isGenreCard &&
            !item._isStudioCard &&
            !item._isNetworkCard &&
            (item._seerrStatus !== undefined ||
                item._mediaType !== undefined ||
                (item.Id && String(item.Id).startsWith('tmdb-')));
        if (isSeerrItem) {
            const mediaType = item._mediaType || (item.Type === 'Series' ? 'tv' : 'movie');
            if (mediaType === 'tv' || item.Type === 'Series') {
                seerrTypeBadgeHtml = `<div class="seerr-type-badge seerr-type-badge--series">SERIES</div>`;
            } else {
                seerrTypeBadgeHtml = `<div class="seerr-type-badge seerr-type-badge--movie">MOVIE</div>`;
            }
        }

        // Top-right status icon; the rules live in seerrCardState
        const seerrState = seerrCardState(item);
        if (seerrState) {
            if (seerrState === 'downloading') {
                // Mirrors Seerr's mini status badge: a spinner replaces the clock while downloading
                seerrBadgeHtml = `<div class="seerr-card-icon seerr-card-icon--requested seerr-card-icon--downloading" title="${escapeHtml(i18n.t('SeerrStatusDownloading'))}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M12 4a8 8 0 1 0 8 8"></path></svg></div>`;
            } else if (seerrState === 'requested') {
                seerrBadgeHtml = `<div class="seerr-card-icon seerr-card-icon--requested" title="Requested"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" data-slot="icon"><path fill-rule="evenodd" d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25ZM12.75 6a.75.75 0 0 0-1.5 0v6c0 .414.336.75.75.75h4.5a.75.75 0 0 0 0-1.5h-3.75V6Z" clip-rule="evenodd"></path></svg></div>`;
            } else if (seerrState === 'partial') {
                seerrBadgeHtml = `<div class="seerr-card-icon seerr-card-icon--partial" title="Partially Available"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" data-slot="icon"><path fill-rule="evenodd" d="M5.25 12a.75.75 0 0 1 .75-.75h12a.75.75 0 0 1 0 1.5H6a.75.75 0 0 1-.75-.75Z" clip-rule="evenodd"></path></svg></div>`;
            } else if (seerrState === 'available') {
                seerrBadgeHtml = `<div class="seerr-card-icon seerr-card-icon--available" title="Available"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" data-slot="icon"><path fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.857-9.809a.75.75 0 0 0-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 1 0-1.06 1.061l2.5 2.5a.75.75 0 0 0 1.137-.089l4-5.5Z" clip-rule="evenodd"></path></svg></div>`;
            }
        }

        // --- 3. Text Generation ---

        let titleText = i18n.ensureBiDi(item.Name);
        let subtitleText = '';

        if (type === 'person') {
            subtitleText = i18n.ensureBiDi(item.Role || item.Type);
        } else if (item.Type === 'Episode') {
            const s = (item.ParentIndexNumber || 0).toString().padStart(2, '0');
            const e = (item.IndexNumber || 0).toString().padStart(2, '0');
            const episodeCode = `S${s}E${e}`;
            const swapEpisodeTitles = prefs.swapEpisodeTitles;

            // Check if this episode is rendered within a "Recently Added" context.
            // Following standard representation, display the parent series name
            // as primary title and episode code/name as the secondary subtitle.
            if (contextType === 'latest') {
                titleText = i18n.ensureBiDi(item.SeriesName || item.Name);
                if (item.ParentIndexNumber === 0) {
                    subtitleText = i18n.ensureBiDi(
                        item.Name
                            ? `${i18n.t('Specials') || 'Special'} - ${item.Name}`
                            : i18n.t('Specials') || 'Special'
                    );
                } else if (item.IndexNumber != null && item.ParentIndexNumber != null) {
                    let epDisplay = `S${item.ParentIndexNumber}:E${item.IndexNumber}`;
                    if (item.IndexNumberEnd) {
                        epDisplay += `-${item.IndexNumberEnd}`;
                    }
                    subtitleText = i18n.ensureBiDi(item.Name ? `${epDisplay} - ${item.Name}` : epDisplay);
                } else {
                    subtitleText = i18n.ensureBiDi(item.Name || '');
                }
            } else if (swapEpisodeTitles) {
                if (contextType === 'season-grid') {
                    titleText = i18n.ensureBiDi(`${e} - ${item.Name}`);
                    subtitleText = '';
                } else {
                    if (useEpisodeBadges) {
                        titleText = i18n.ensureBiDi(item.Name);
                    } else {
                        titleText = i18n.ensureBiDi(`${episodeCode} - ${item.Name}`);
                    }
                    subtitleText = i18n.ensureBiDi(item.SeriesName || '');
                }
            } else {
                /*
                 * ============================================================
                 * Landscape & List Layout Episode Title Formatting
                 * ============================================================
                 * When in landscape mode (thumbs) or list mode (options.showMeta),
                 * display the parent series name as the primary title and the
                 * episode name as the subtitle/meta so multi-series lists remain
                 * informative and easy to navigate on TV displays.
                 * ============================================================
                 */
                if (isLandscape || options.showMeta) {
                    if (contextType === 'season-grid') {
                        // Season episode grid: episode number and title
                        titleText = i18n.ensureBiDi(`${e} - ${item.Name}`);
                        subtitleText = '';
                    } else {
                        // Top-level episode view / list view: keep Series Name prominent
                        titleText = i18n.ensureBiDi(item.SeriesName || item.Name);

                        // If episode badges are active, episode number is inside badge
                        if (useEpisodeBadges) {
                            subtitleText = i18n.ensureBiDi(item.Name);
                        } else {
                            subtitleText = i18n.ensureBiDi(`${episodeCode} - ${item.Name}`);
                        }
                    }
                } else {
                    /*
                     * ========================================================
                     * Poster & Small-Poster Episode Title Formatting
                     * ========================================================
                     * In vertical card orientations, reserve space for concise
                     * identifiers to prevent multi-line card overflow.
                     * ========================================================
                     */
                    if (useEpisodeBadges) {
                        subtitleText = '';
                    } else {
                        subtitleText = i18n.ensureBiDi(`${episodeCode} `);
                    }
                }
            }
        } else if (type === 'season' || item.Type === 'Season') {
            if (contextType === 'season-grid') {
                if (item.IndexNumber === 0) {
                    titleText = i18n.t('Specials');
                } else {
                    titleText = i18n.t('SeasonValue', [item.IndexNumber]);
                }
            } else {
                titleText = i18n.ensureBiDi(item.SeriesName || item.Name);
                subtitleText = i18n.ensureBiDi(
                    item.IndexNumber === 0
                        ? i18n.t('Specials')
                        : item.Name || (item.IndexNumber ? i18n.t('SeasonValue', [item.IndexNumber]) : '')
                );
            }
        } else if (item.Type === 'TvChannel') {
            titleText = i18n.ensureBiDi(item.Number ? `${item.Number} - ${item.Name}` : item.Name);
            subtitleText = i18n.ensureBiDi(item.CurrentProgram?.Name || '');
        } else if (item.Type === 'Program') {
            titleText = i18n.ensureBiDi(item.Name);
            subtitleText = i18n.ensureBiDi(item.ChannelName || '');
        } else {
            // Movies/Shows - show year and role if available
            const parts = [];

            if (item.Type === 'MusicAlbum' || item.Type === 'Audio') {
                // Music: Prioritize Artist Name
                const artist = item.AlbumArtist || (item.Artists && item.Artists[0]) || item.Artist;
                if (artist) parts.push(artist);
                else if (item.ProductionYear) parts.push(item.ProductionYear);
            } else {
                // Series or Movie presentation
                if (!options.showMeta) {
                    if (item.Type === 'Series') {
                        // Series year formatting matching standard representation:
                        // - Continuing series: e.g. "2026 - Present"
                        // - Ended series: e.g. "2016 - 2021" (or single year if start === end)
                        // - Standard year fallback: e.g. "2026"
                        const prodYear = item.ProductionYear;
                        if (item.Status === 'Continuing') {
                            // Fetch localized template string with production year interpolated
                            const trans = i18n.t('SeriesYearToPresent', [prodYear || '']);

                            // Fallback safely to English default if i18n dictionary is not yet hydrated
                            const presentText =
                                trans && trans !== 'SeriesYearToPresent'
                                    ? trans
                                    : prodYear
                                      ? `${prodYear} - Present`
                                      : 'Present';
                            parts.push(presentText);
                        } else if (item.EndDate && prodYear) {
                            try {
                                const endYear = new Date(item.EndDate).getFullYear();
                                if (endYear && !isNaN(endYear) && endYear !== prodYear) {
                                    parts.push(`${prodYear} - ${endYear}`);
                                } else {
                                    parts.push(prodYear);
                                }
                            } catch {
                                parts.push(prodYear);
                            }
                        } else if (prodYear) {
                            parts.push(prodYear);
                        }
                    } else if (item.ProductionYear) {
                        parts.push(item.ProductionYear);
                    }
                }

                // Support both standard Role and _roleName (from MediaGrid mapping)
                const role = item.Role || item._roleName;
                if (role) {
                    if (item._isCrew) {
                        parts.push(role);
                    } else {
                        parts.push(i18n.t('LabelAsRole', [role]));
                    }
                }
            }

            subtitleText = parts.join(' · ');
        }

        // Server-provided secondary line (e.g. Home Screen Sections "Upcoming" countdown)
        if (item._subtitleOverride) {
            subtitleText = item._subtitleOverride;
        }

        // --- 3.4. Label Visibility Styles & Special Card Overrides ---
        const cardLabelStyle = prefs.cardLabelStyle || 'default';
        if (item._isStudioCard || item._isNetworkCard || item._isGenreCard || item._hideCardLabels) {
            titleText = '';
            subtitleText = '';
        } else if (!options.showMeta) {
            if (cardLabelStyle === 'titleOnly' || cardLabelStyle === 'titleOnly2Lines') {
                subtitleText = '';
            } else if (cardLabelStyle === 'hidden') {
                titleText = '';
                subtitleText = '';
            }
        }

        // Title/subtitle derive from server-supplied fields (Name, SeriesName,
        // ChannelName, CurrentProgram.Name, Role...) and land in innerHTML —
        // escape once here, after all composition is done.
        titleText = escapeHtml(titleText);
        subtitleText = escapeHtml(subtitleText);

        // --- 3.5. List View Override ---
        // In list-view, we want the Title on the left and EVERY other piece of info
        // (Year, Role, Rating, Score) on the right. We move subtitle parts to metaHtml.
        let listExtraInfo = '';
        if (options.showMeta && subtitleText) {
            listExtraInfo = `<span class="card-meta-extra">${subtitleText}</span>`;
            subtitleText = ''; // Clear it so it doesn't stay on the left with the title
        }

        // --- 4. HTML Assembly ---

        let cssClass = isLandscape ? 'media-card landscape' : 'media-card';
        // 'artist' is an alias for the square type — same 1:1 aspect ratio card.
        // In Expanded Posters layout, person cards (cast/crew/guest stars) render as square (1:1) cards.
        if (type === 'square' || type === 'artist' || (isExpanded && type === 'person')) cssClass = 'media-card square';

        // -------------------------------------------------------------
        // PROGRESS MARKER CLASS
        // -------------------------------------------------------------
        // When active playback progress exists on the card, we attach 'has-progress'.
        // This enables styling hooks (such as shifting bottom badges upward) to prevent
        // visual collisions with the floating progress bar track.
        // -------------------------------------------------------------
        if (progressHtml) {
            cssClass += ' has-progress';
        }

        // -------------------------------------------------------------
        // BOTTOM BADGES MARKER CLASS
        // -------------------------------------------------------------
        // If bottom badges exist on this item (Watched, Versions count, or Favorite),
        // we attach 'has-bottom-badges'. This allows layouts with integrated artwork labels
        // (such as Expanding mode) to elevate the title and subtitle above the badges.
        // -------------------------------------------------------------
        const hasBottomBadges = !!(playedBadgeHtml || versionCountBadgeHtml || favoriteBadgeHtml);
        if (hasBottomBadges) {
            cssClass += ' has-bottom-badges';
        }

        // Live TV Channel card classification
        if (item.Type === 'TvChannel') {
            cssClass += ' tv-channel-card';
        }

        if (item._isStudioCard || item._isNetworkCard || type === 'logo') {
            cssClass += ' seerr-logo-card';
        }
        if (item._isGenreCard) {
            cssClass += ' seerr-genre-card';
        }

        // -------------------------------------------------------------
        // GRID CARD MARKER
        // -------------------------------------------------------------
        // If this card is rendered in a 2D vertical grid context (like a
        // Library grid, Search grid, or Genre category sub-grid), we append
        // the 'grid-card' class. This allows us to cleanly exclude grid cards
        // from modern expanding transformations and label positioning in CSS.
        // -------------------------------------------------------------
        if (isGrid) {
            cssClass += ' grid-card';
        }
        // LAZY LOAD: Use data-src and 1x1 transparent gif placeholder
        const placeholder = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
        // Attach fallback data for LazyLoader to use on error
        const fbData = CardRenderer.getFallbackData(item.Name);
        const hideInitials = type === 'library';
        const dataAttributes = `data-src="${imageUrl}" data-fb-name="${escapeHtml(fbData.name)}" data-fb-init="${escapeHtml(fbData.initials)}" data-fb-grad="${fbData.gradNum}" ${hideInitials ? 'data-fb-hide-initials="true"' : ''}`;

        // ====================================================================
        // Expansion Eligibility Strategy
        // ====================================================================
        // We allow eligible poster cards on horizontal tracks to expand
        // horizontally on focus/hover.
        //
        // NOTE: We now allow posters to expand even if they do not have a valid
        // imageUrl (falling back to a premium gradient). In this case, the gradient
        // will expand smoothly and overlay the inside title and subtitle on focus/hover.
        //
        // CRITICAL GRID SAFETY: We must explicitly check if the card is inside a vertical grid (!isGrid).
        // If a card inside a vertical grid expands horizontally, it will shift and overlap with the
        // neighboring cards in the grid column structure, breaking grid alignment.
        // ====================================================================
        const canExpand =
            isExpanding &&
            !isLandscape &&
            !isGrid &&
            (type === 'poster' || type === 'movie' || type === 'series' || type === 'season');

        let thumbPart = '';
        if (canExpand) {
            // Retrieve resolution boundaries for the modern-expanded card format.
            const thumbParams = imageService.getParams('expanded-poster');
            const hasThumb = item.ImageTags && item.ImageTags.Thumb;
            const hasBackdrop = item.BackdropImageTags && item.BackdropImageTags.length > 0;
            const hasParentBackdrop = item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0;
            const hasSeriesBackdrop =
                item.SeriesId && item.SeriesBackdropImageTags && item.SeriesBackdropImageTags.length > 0;

            const resolveThumb = () => {
                if (hasThumb) {
                    return _imgUrl(itemId, 'Thumb', {
                        maxWidth: thumbParams.maxWidth,
                        quality: thumbParams.quality,
                        tag: item.ImageTags.Thumb
                    });
                }
                return '';
            };

            const resolveBackdrop = () => {
                if (hasBackdrop) {
                    return _imgUrl(itemId, 'Backdrop', {
                        maxWidth: thumbParams.maxWidth,
                        quality: thumbParams.quality,
                        tag: item.BackdropImageTags[0]
                    });
                } else if (hasParentBackdrop) {
                    return _imgUrl(item.ParentBackdropItemId || item.SeriesId, 'Backdrop', {
                        maxWidth: thumbParams.maxWidth,
                        quality: thumbParams.quality,
                        tag: item.ParentBackdropImageTags[0]
                    });
                } else if (hasSeriesBackdrop) {
                    return _imgUrl(item.SeriesId, 'Backdrop', {
                        maxWidth: thumbParams.maxWidth,
                        quality: thumbParams.quality,
                        tag: item.SeriesBackdropImageTags[0]
                    });
                }
                return '';
            };

            let thumbUrl = '';
            if (preferBackdrops) {
                thumbUrl = resolveBackdrop() || resolveThumb();
            } else {
                thumbUrl = resolveThumb() || resolveBackdrop();
            }

            // Ultimate Fallback: Utilize the high-resolution primary poster image itself.
            // When expanded, the CSS crops this horizontally using object-fit cover.
            if (!thumbUrl) {
                const primaryTag = item.ImageTags?.Primary || item.AlbumPrimaryImageTag;
                let targetId = itemId;

                // Fallback to album art for tracks.
                if (item.Type === 'Audio' && item.AlbumId && !primaryTag) {
                    targetId = item.AlbumId;
                }

                thumbUrl = _imgUrl(targetId, 'Primary', {
                    maxWidth: thumbParams.maxWidth,
                    quality: thumbParams.quality,
                    ...(primaryTag ? { tag: primaryTag } : {})
                });
            }

            if (thumbUrl) {
                // Return image tag with data-thumb-src. The image is downloaded eagerly
                // on-demand when the card receives focus to preserve precious memory.
                thumbPart = `<img data-thumb-src="${thumbUrl}" class="thumb-layer" alt="" />`;
            }
        }

        // ====================================================================
        // --- Image/Fallback Part Assembly ---
        // ====================================================================
        // If an image URL exists, we construct the image tags with both lazy-loading
        // and expanding-poster support. If no image is available, we construct
        // the premium gradient fallback.
        // ====================================================================
        // ====================================================================
        // Check if BlurHash placeholders are disabled globally or specifically in library grids
        // --------------------------------------------------------------------
        // Global setting ('litefin:disableBlurhash') stops blurhash across the entire app.
        // Library setting ('pref:disableLibraryBlurhash') defaults to true (enabled toggle)
        // to stop CPU-intensive DCT decoding on low-power TV chipsets when browsing library grids.
        // When disabled, no <canvas> element is injected, leaving the standard CSS dark skeleton.
        // ====================================================================
        const isLibraryContext = contextType === 'library' || isGrid || type === 'library';
        const isLibraryBlurHashDisabled = isLibraryContext && isLibraryBlurHashDisabledPref;
        const isBlurHashDisabled = isGlobalBlurHashDisabled || isLibraryBlurHashDisabled;

        // Only inject the canvas element if BlurHash is present and not suppressed
        const blurHashHtml =
            blurHash && !isBlurHashDisabled
                ? `<canvas class="blurhash-canvas" data-blurhash="${blurHash}"></canvas>`
                : '';
        const imagePart = imageUrl
            ? `${imageInnerHtml}${thumbPart}${blurHashHtml}<img src="${placeholder}" ${dataAttributes} alt="${escapeHtml(item.Name)}" class="lazy ${canExpand ? 'poster-layer' : ''}" />`
            : `${CardRenderer.getFallbackHtml(item, isLandscape, { hideInitials, isLibrary: type === 'library' })}`;
        const finalContextType = contextType || item.Type;

        const hideLibraryLabelsPref = prefs.hideLibraryLabels === 'true';

        // Outside label hiding logic for library cards:
        // - Hide if user enabled 'pref:hideLibraryLabels'
        // - Hide if dynamic library thumb mode is enabled (which has text centered on the card with a tint)
        // - Hide if Expanding layout (in-artwork inside labels)
        // For Modern, Expanded, Modern Posters, and Classic layouts, outside label is shown below card unless hideLibraryLabelsPref is true
        const isHiddenLibraryLabel = type === 'library' && (isDynamicThumb || isExpanding || hideLibraryLabelsPref);

        // --- 5. Optional Meta Row (list view) ---
        // showMeta injects an additional row with rating + year + runtime for
        // dense list-view cards. Only requested by _renderGrid() in list mode.
        let metaHtml = '';
        if (options.showMeta) {
            const metaParts = [];
            if (item.OfficialRating) metaParts.push(`<span class="card-meta-rating">${item.OfficialRating}</span>`);
            if (item.CommunityRating && shouldShowScore(item))
                // Render the unified SVG rating star instead of the legacy Unicode character.
                metaParts.push(
                    `<span class="card-meta-score">${detailsIcons.ratingStar}${item.CommunityRating.toFixed(1)}</span>`
                );
            if (item.ProductionYear) metaParts.push(`<span class="card-meta-year">${item.ProductionYear}</span>`);
            if (item.RunTimeTicks) {
                const mins = Math.round(item.RunTimeTicks / 600000000);
                const hrs = Math.floor(mins / 60);
                const rem = mins % 60;
                const timeStr = hrs > 0 ? `${hrs}h ${rem}m` : `${mins}m`;
                metaParts.push(`<span class="card-meta-runtime">${timeStr}</span>`);
            }
            if (metaParts.length > 0 || listExtraInfo) {
                metaHtml = `<div class="card-meta">${listExtraInfo}${metaParts.join('')}</div>`;
            }
        }

        // ====================================================================
        // --- 5. Integrated vs External Labels (Expanding vs Modern / Expanded / Classic) ---
        // ====================================================================
        // The display architecture differs across layout engines:
        //
        // 1. In Expanding Posters layout ('expanding'):
        //    - Landscape and square cards integrate labels INSIDE.
        //    - Expandable posters render BOTH to support smooth focus crossfade.
        //
        // 2. In Modern ('modern'), Modern Cards ('expanded') & Modern Posters ('modern-posters'):
        //    - Titles and subtitles render cleanly OUTSIDE below cards (style).
        //    - Standard outside labels provide maximum legibility without cluttering card artwork.
        //
        // 3. In Classic layout ('classic'):
        //    - Standard outside labels underneath cards.
        // ====================================================================
        const isSquare =
            type === 'square' || type === 'artist' || ((isExpanded || isModernPosters) && type === 'person');
        // In vertical 2D grids (!isGrid is false), we disable inside integrated labels
        // and force standard outside labels to keep the entire grid uniform and clean.
        // In Modern ('modern'), Modern Cards ('expanded') & Modern Posters ('modern-posters'), titles and subtitles render cleanly outside below cards.
        // In Expanding Posters ('expanding'), landscape, square, and expanding cards render inside overlay labels.
        const renderInside = isExpanding && (isLandscape || isSquare || canExpand) && !isGrid;
        const renderOutside =
            (!isExpanding && !isExpanded) ||
            isExpanded ||
            isModernPosters ||
            isModern ||
            isGrid ||
            (isExpanding && !isLandscape && !isSquare);

        // Final visibility logic (Classic vs Modern vs Expanded)
        // For library cards, inside .card-info is bypassed in favor of clean native artwork or .card-overlay-label on dynamic thumbs
        const showInside =
            renderInside &&
            type !== 'library' &&
            !isHiddenLibraryLabel &&
            (options.showMeta || cardLabelStyle !== 'hidden');
        const showOutside = renderOutside && !isHiddenLibraryLabel && (options.showMeta || cardLabelStyle !== 'hidden');
        const expansionClass = canExpand ? ' has-expansion' : '';

        const gameBadgeHtml = CardRenderer.getGameBadgeHtml(item);
        const animeBadgeHtml = CardRenderer.getAnimeBadgeHtml(item, options);
        const ratingBadgeHtml = CardRenderer.getCardRatingBadgeHtml(item, options);

        /*
         * ====================================================================
         * Metadata Badge Container
         * ====================================================================
         * Assembles unified badges across all media row layouts:
         * - Top Left: Episode code (SxxExx)
         * - Top Right: Video Quality (4K, 1080p, HDR) or Unplayed Episodes count
         * - Bottom Left: Version count, Favorite badge (heart icon), anime/audio markers
         * - Bottom Right: Watched indicator (played checkmark)
         * - Outside overlays: Seerr request/type chips
         * ====================================================================
         */
        // Rank badge for ordered rows (Home Screen Sections "Top Ten")
        const rankBadgeHtml = item._rank ? `<div class="card-rank-badge">${parseInt(item._rank, 10)}</div>` : '';

        const badgeContainer = `
            ${rankBadgeHtml}
            ${episodeBadgeHtml}
            ${unplayedCountBadgeHtml}
            ${qualityBadgeHtml}
            ${gameBadgeHtml}
            ${versionCountBadgeHtml}
            ${favoriteBadgeHtml}
            ${playedBadgeHtml}
            ${seerrTypeBadgeHtml}
            ${seerrBadgeHtml}
            ${animeBadgeHtml}
            ${ratingBadgeHtml}
        `;

        /*
         * On artwork, corner badges are grouped in flex rows. Fixed offsets
         * cannot clear neighbours whose text width varies (SxxExx, quality),
         * so the wrappers let each badge take its natural width and keep the
         * rating beside its neighbour. The list view above keeps the original
         * flat badgeContainer markup.
         */
        const hasTopLeftBadge = !!(rankBadgeHtml || episodeBadgeHtml);
        const topLeftGroupHtml = hasTopLeftBadge
            ? `<div class="card-top-left-badges">${rankBadgeHtml}${episodeBadgeHtml}${ratingBadgeHtml}</div>`
            : ratingBadgeHtml;
        const hasTopRightBadge = !!(unplayedCountBadgeHtml || qualityBadgeHtml || gameBadgeHtml || seerrBadgeHtml);
        const topRightGroupHtml = hasTopRightBadge
            ? `<div class="card-top-right-badges">${unplayedCountBadgeHtml}${qualityBadgeHtml}${gameBadgeHtml}${seerrBadgeHtml}</div>`
            : '';
        const artworkBadgeContainer = `
            ${versionCountBadgeHtml}
            ${favoriteBadgeHtml}
            ${playedBadgeHtml}
            ${seerrTypeBadgeHtml}
            ${animeBadgeHtml}
            ${topLeftGroupHtml}
            ${topRightGroupHtml}
        `;

        const seriesIdAttr = item.SeriesId ? animeMarkerService.normalizeId(item.SeriesId) : '';

        const html = `
            <button class="${cssClass}${expansionClass}" data-item-id="${itemId}" data-series-id="${seriesIdAttr}" data-raw-series-id="${item.SeriesId || ''}" data-type="${item.Type}" data-item-type="${item.Type}" data-collection-type="${item.CollectionType || ''}" data-context-type="${finalContextType}" data-channel-id="${item.ChannelId || ''}" data-media-type="${item._mediaType || ''}" data-tmdb-id="${item._tmdbId || ''}" tabindex="0">
                <div class="card-image">
                    ${imagePart}
                    ${progressHtml}
                    ${videoBadgeHtml}
                    ${!options.showMeta ? artworkBadgeContainer : ''}
                    ${
                        showInside
                            ? `
                    <div class="card-info inside">
                        ${
                            options.showMeta
                                ? `
                        <div class="card-title-row">
                            <div class="card-title"><span>${titleText}</span></div>
                            ${badgeContainer}
                        </div>
                        `
                                : `<div class="card-title"><span>${titleText}</span></div>`
                        }
                        ${subtitleText ? `<div class="card-subtitle"><span>${subtitleText}</span></div>` : ''}
                        ${metaHtml}
                    </div>
                    `
                            : ''
                    }
                </div>
                ${
                    showOutside
                        ? `
                <div class="card-info">
                    ${
                        options.showMeta
                            ? `
                    <div class="card-title-row">
                        <div class="card-title"><span>${titleText}</span></div>
                        ${badgeContainer}
                    </div>
                    `
                            : `<div class="card-title"><span>${titleText}</span></div>`
                    }
                    ${subtitleText ? `<div class="card-subtitle"><span>${subtitleText}</span></div>` : ''}
                    ${metaHtml}
                </div>
                `
                        : ''
                }
            </button>
        `;

        // Cache the output for reuse during this render context (bounded FIFO,
        // mirroring _itemCache eviction above)
        if (!hasSeerrDownloads && CardRenderer._htmlCache.size >= CardRenderer._MAX_HTML_CACHE_CAPACITY) {
            CardRenderer._htmlCache.delete(CardRenderer._htmlCache.keys().next().value);
        }
        if (!hasSeerrDownloads) CardRenderer._htmlCache.set(itemCacheKey, html);
        return html;
    }

    /**
     * Helper to get raw fallback data (for lazy generation on error)
     * @public
     */
    static getFallbackData(itemName) {
        const name = itemName || 'Unknown';

        let hash = 0;
        for (let i = 0; i < name.length; i++) {
            hash = name.charCodeAt(i) + ((hash << 5) - hash);
        }
        const gradNum = (Math.abs(hash) % 6) + 1;

        const words = name.split(/[\s_-]+/);
        let initials = words[0] ? words[0][0] : '?';
        if (words.length > 1 && words[1]) initials += words[1][0];
        initials = initials.toUpperCase();

        return { name, initials, gradNum };
    }

    /**
     * Helper to load a fallback gradient card with initials
     * @public
     * @param {Object} item - The item
     * @param {boolean} isLandscape - Layout mode
     * @param {Object} [options] - Options
     * @param {boolean} [options.hideInitials=false] - Whether to hide initials
     */
    static getFallbackHtml(item, isLandscape, options = {}) {
        const data = CardRenderer.getFallbackData(item.Name);
        const hideInitials = options.hideInitials || false;
        const isLibrary = options.isLibrary || item.Type === 'CollectionFolder' || item.CollectionType !== undefined;
        const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows');
        const isModernOrExpanded =
            mediaLayout === 'modern' || mediaLayout === 'expanded' || mediaLayout === 'modern-posters';
        const isGameItem = CardRenderer.isGame(item);
        const gameIconSvg = isGameItem ? getStaticIcon('detailsIcons', 'gamepad', 'outlined') : '';

        // Media library fallback thumbs must ALWAYS display their text/title inside the card
        // across all layout modes so the fallback is never rendered as an empty blank box.
        const showName = isLibrary || hideInitials || !isModernOrExpanded;

        return `
            <div class="media-fallback grad-${data.gradNum} ${isGameItem ? 'game-fallback' : ''}">
                ${isGameItem ? `<div class="media-fallback-game-icon">${gameIconSvg}</div>` : ''}
                ${!hideInitials ? `<div class="media-fallback-initials">${escapeHtml(data.initials)}</div>` : ''}
                ${showName ? `<div class="media-fallback-name">${escapeHtml(data.name)}</div>` : ''}
            </div>
        `;
    }

    /**
     * Create generic skeleton loader HTML.
     * Adapts the card shape to match the active view mode so skeletons
     * visually match what the real cards will look like.
     *
     * @param {number}  count      - Number of skeleton cards to generate
     * @param {boolean} isLandscape - Whether the content is landscape (episodes/networks)
     * @param {string}  [viewMode='poster'] - Active view mode identifier
     * @returns {string} HTML string
     */
    static createSkeletonHtml(count = 10, isLandscape = false, viewMode = 'poster', hideLabels = false) {
        // Determine the CSS class suffix that matches the real card's layout
        /*
         * ====================================================================
         * Skeleton Card Classification
         * ====================================================================
         * Match the visual skeleton silhouette to the selected view mode.
         * List skeletons must be evaluated first so horizontal rows render
         * properly even when in landscape-defaulting library collections.
         * ====================================================================
         */
        let cardClass = 'media-card skeleton';
        if (viewMode === 'list') {
            // List skeletons are horizontal strips with a small image + text block
            cardClass += ' list-skeleton';
        } else if (isLandscape || viewMode === 'thumb') {
            // Standard 16:9 landscape skeleton cards
            cardClass += ' landscape';
        } else if (viewMode === 'square') {
            // 1:1 square ratio skeleton cards
            cardClass += ' square';
        } else if (viewMode === 'banner') {
            // Wide horizontal banners
            cardClass += ' landscape';
        }
        // 'poster' and 'small-poster' use the default portrait shape

        const cardLabelStyle = storage.getItem('pref:cardLabelStyle') || 'default';
        const skeletonHideLabels = hideLabels || (viewMode !== 'list' && cardLabelStyle === 'hidden');
        const skeletonHideSubtitle =
            viewMode !== 'list' &&
            (cardLabelStyle === 'titleOnly' || cardLabelStyle === 'titleOnly2Lines' || cardLabelStyle === 'hidden');

        let html = '';
        for (let i = 0; i < count; i++) {
            const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows');
            const isModern = mediaLayout === 'modern';
            const isExpanded = mediaLayout === 'expanded';
            const isModernPosters = mediaLayout === 'modern-posters';
            const isSquare =
                viewMode === 'square' ||
                viewMode === 'artist' ||
                ((isExpanded || isModernPosters) && viewMode === 'person');
            const isIntegratedModern =
                isModern && (isLandscape || viewMode === 'thumb' || viewMode === 'banner' || isSquare);
            const isPortraitModern = isModern && !isLandscape && !isSquare;

            if (viewMode === 'list') {
                // List skeleton: horizontal strip
                html += `
                <div class="${cardClass}">
                    <div class="card-image skeleton-image skeleton-shimmer"></div>
                    ${
                        !skeletonHideLabels
                            ? `
                    <div class="card-info">
                        <div class="card-title skeleton-line skeleton-shimmer w-80"></div>
                        ${!skeletonHideSubtitle ? `<div class="card-subtitle skeleton-line skeleton-shimmer w-50 mt-8"></div>` : ''}
                    </div>
                    `
                            : ''
                    }
                </div>
            `;
            } else {
                const infoHtml = !skeletonHideLabels
                    ? `
                    <div class="card-info${isIntegratedModern ? ' inside' : ''}">
                        <div class="card-title skeleton-line skeleton-shimmer w-80${isIntegratedModern ? '' : ' m-auto'}"></div>
                        ${isIntegratedModern || cardLabelStyle === 'titleOnly2Lines' ? `<div class="card-title skeleton-line skeleton-shimmer w-50 mt-4${isIntegratedModern ? '' : ' m-auto'}"></div>` : ''}
                        ${!skeletonHideSubtitle ? `<div class="card-subtitle skeleton-line skeleton-shimmer w-50${isIntegratedModern ? '' : ' m-auto'} mt-8"></div>` : ''}
                    </div>
                `
                    : '';

                html += `
                <div class="${cardClass}">
                    <div class="card-image skeleton-image skeleton-shimmer">
                        ${isIntegratedModern || isPortraitModern ? infoHtml : '<!-- Space reserved by aspect-ratio padding -->'}
                    </div>
                    ${!skeletonHideLabels && !isIntegratedModern && !isPortraitModern ? infoHtml : ''}
                </div>
            `;
            }
        }
        return html;
    }
}

export default CardRenderer;
