/**
 * ============================================================================
 * Litefin - MDBList Ratings Formatter & Provider Resolver
 * ============================================================================
 * Provides centralized provider mapping, decimal precision formatting,
 * scale normalization (0-10 vs 0-100), and HTML generation for ratings
 * from MDBList, WhatsOn, Simkl, and other metadata aggregators.
 *
 * Supports Jellyfin 12.0 float updates and maintains backwards compatibility
 * with legacy Jellyfin 10.xx server plugin responses.
 * ============================================================================
 */

/**
 * Provider alias normalization mapping.
 * Resolves sub-provider source keys and user-input variants to their canonical identity.
 */
const PROVIDER_ALIASES = {
    whatson_imdb: 'imdb',
    simkl_imdb: 'imdb',
    whatson_tmdb: 'tmdb',
    whatson_trakt: 'trakt',
    whatson_tomatoes: 'tomatoes',
    rt: 'tomatoes',
    rottentomatoes: 'tomatoes',
    rotten_tomatoes: 'tomatoes',
    whatson_popcorn: 'popcorn',
    tomatoesaudience: 'popcorn',
    audience: 'popcorn',
    rotten_tomatoes_audience: 'popcorn',
    whatson_metacritic: 'metacritic',
    whatson_metacriticuser: 'metacriticuser',
    metacriticus: 'metacriticuser',
    metacritic_user: 'metacriticuser',
    whatson_letterboxd: 'letterboxd',
    simkl_mal: 'myanimelist',
    mal: 'myanimelist',
    allocine: 'allocine_critics'
};

/**
 * Provider display names for accessibility labels, tooltips, and ALTs.
 */
const PROVIDER_NAMES = {
    imdb: 'IMDb',
    imdb_top_250: 'IMDb Top 250',
    tmdb: 'TMDb',
    tomatoes: 'Rotten Tomatoes',
    popcorn: 'Rotten Tomatoes Audience',
    metacritic: 'Metacritic',
    metacriticuser: 'Metacritic User',
    metacriticms: 'Metacritic Must-See',
    trakt: 'Trakt',
    letterboxd: 'Letterboxd',
    simkl: 'Simkl',
    myanimelist: 'MyAnimeList',
    anilist: 'AniList',
    kinopoisk: 'Kinopoisk',
    senscritique: 'SensCritique',
    allocine_critics: 'AlloCiné Critics',
    allocine_users: 'AlloCiné Users',
    betaseries: 'BetaSeries',
    rogerebert: 'RogerEbert.com',
    tvmaze: 'TVmaze',
    mdblist: 'MDBList',
    whatson: 'WhatsOn'
};

/**
 * Normalizes a raw source key using the alias directory.
 *
 * @param {string} source - Provider source key
 * @returns {string} Normalized canonical provider key
 */
export function normalizeSourceKey(source) {
    // Convert source to lowercase string for consistent matching
    const s = String(source || '')
        .trim()
        .toLowerCase();
    return PROVIDER_ALIASES[s] || s;
}

/**
 * Safely parses any rating value (number, string, or decimal) into a float.
 * Returns null if the value is not valid or empty.
 *
 * @param {*} value - Raw value from API response
 * @returns {number|null} Numeric representation or null
 */
export function parseNumericValue(value) {
    // Check for null or undefined input
    if (value === null || value === undefined || value === '') {
        return null;
    }

    // Attempt float parsing
    const num = parseFloat(value);
    if (Number.isNaN(num) || !Number.isFinite(num)) {
        return null;
    }

    return num;
}

/**
 * Formats a provider rating value with typographic precision.
 *
 * - 0-10 Scale (IMDb, Letterboxd, Simkl, MAL, etc.): Formats with 1 decimal place (e.g. 8.5, 7.0).
 * - 0-100 / Percentage Scale (RT, Trakt, Metacritic, MDBList): Formats as rounded integer (e.g. 85%).
 * - Bidirectional Fallback: Calculates from `score` if `value` is null, and vice versa.
 *
 * @param {string} source - Raw provider source key
 * @param {*} rawValue - Native provider value (0-10 or 0-100)
 * @param {*} rawScore - Normalized score (0-100)
 * @returns {{ text: string, numeric0to10: number, isPercentage: boolean }|null}
 */
export function formatRatingValue(source, rawValue, rawScore) {
    // Resolve canonical provider identity
    const canonical = normalizeSourceKey(source);
    const val = parseNumericValue(rawValue);
    const score = parseNumericValue(rawScore);

    // If neither value nor score is valid, we cannot format
    if (val === null && score === null) {
        return null;
    }

    // Determine scale family based on provider
    switch (canonical) {
        // --- Percentage / 0-100 Scale Providers ---
        case 'tomatoes':
        case 'popcorn':
        case 'trakt':
        case 'mdblist':
        case 'whatson': {
            // Prioritize score or scale up value if value is out of 10
            let pScore = score !== null ? score : val;
            if (pScore !== null && pScore <= 10 && pScore > 0) {
                pScore = pScore * 10;
            }
            if (pScore === null) return null;

            const rounded = Math.round(pScore);
            return {
                text: `${rounded}%`,
                numeric0to10: rounded / 10,
                isPercentage: true
            };
        }

        // --- Metacritic (0-100 integer score without % sign) ---
        case 'metacritic':
        case 'metacriticms': {
            let mScore = score !== null ? score : val;
            if (mScore !== null && mScore <= 10 && mScore > 0) {
                mScore = mScore * 10;
            }
            if (mScore === null) return null;

            const rounded = Math.round(mScore);
            return {
                text: `${rounded}`,
                numeric0to10: rounded / 10,
                isPercentage: false
            };
        }

        // --- TMDb (MDBList sometimes returns 0-100, WhatsOn returns decimal 0-10) ---
        case 'tmdb': {
            let tVal = val !== null ? val : score !== null ? score / 10 : null;
            if (tVal !== null && tVal > 10) {
                tVal = tVal / 10;
            }
            if (tVal === null) return null;

            return {
                text: tVal.toFixed(1),
                numeric0to10: tVal,
                isPercentage: false
            };
        }

        // --- Metacritic User (0-10 decimal or 0-100) ---
        case 'metacriticuser': {
            let muVal = val !== null ? val : score !== null ? score / 10 : null;
            if (muVal !== null && muVal > 10) {
                muVal = muVal / 10;
            }
            if (muVal === null) return null;

            return {
                text: muVal.toFixed(1),
                numeric0to10: muVal,
                isPercentage: false
            };
        }

        // --- Standard 0-10 Scale Providers (IMDb, Simkl, Letterboxd, MAL, AniList, Kinopoisk, etc.) ---
        case 'imdb':
        case 'imdb_top_250':
        case 'letterboxd':
        case 'simkl':
        case 'myanimelist':
        case 'anilist':
        case 'kinopoisk':
        case 'senscritique':
        case 'allocine_critics':
        case 'allocine_users':
        case 'betaseries':
        case 'rogerebert':
        case 'tvmaze':
        default: {
            let standardVal = val !== null ? val : score !== null ? score / 10 : null;
            // If the provider returned a 100-scale value unexpectedly, normalize to 10
            if (standardVal !== null && standardVal > 10) {
                standardVal = standardVal / 10;
            }
            if (standardVal === null) return null;

            return {
                text: standardVal.toFixed(1),
                numeric0to10: standardVal,
                isPercentage: false
            };
        }
    }
}

/**
 * Resolves the appropriate icon asset filename and CSS classes for a given provider rating.
 *
 * @param {string} source - Provider source key
 * @param {*} rawValue - Native value
 * @param {*} rawScore - Score value
 * @param {Object} [features] - Optional WhatsOn/MDBList metadata features (e.g. IMDb Top 250 rank)
 * @param {Object} [settings] - Optional WebClientSettings configuration from server
 * @returns {{ assetName: string|null, className: string, displayName: string, formattedText: string, numeric0to10: number }}
 */
export function getMdbProviderInfo(source, rawValue, rawScore = null, features = null, settings = null) {
    // Resolve canonical identity and formatted numerical value
    const canonical = normalizeSourceKey(source);
    const formatted = formatRatingValue(source, rawValue, rawScore);
    const score0to100 = formatted ? formatted.numeric0to10 * 10 : 0;
    const displayName = PROVIDER_NAMES[canonical] || canonical.charAt(0).toUpperCase() + canonical.slice(1);

    // If value cannot be formatted, return empty descriptor
    if (!formatted) {
        return {
            assetName: null,
            className: `icon-${canonical}`,
            displayName,
            formattedText: '',
            numeric0to10: 0
        };
    }

    // 1. IMDb & IMDb Top 250 check (honors enableImdbTop250Icon setting)
    if (canonical === 'imdb') {
        const topRanking = features?.imdb_top_ranking || features?.imdbTopRanking || features?.ImdbTopRanking;
        const allowTop250 = settings ? settings.top250 === true : true;
        if (allowTop250 && topRanking && parseInt(topRanking, 10) > 0 && parseInt(topRanking, 10) <= 250) {
            return {
                assetName: 'imdb_top_250.png',
                className: 'icon-imdb-top250',
                displayName: 'IMDb Top 250',
                formattedText: formatted.text,
                numeric0to10: formatted.numeric0to10
            };
        }
        return {
            assetName: 'IMDb.png',
            className: 'icon-imdb',
            displayName,
            formattedText: formatted.text,
            numeric0to10: formatted.numeric0to10
        };
    }

    // 2. Rotten Tomatoes Critics (Fresh vs Rotten vs Certified, honors enableWebExtraTomatoesCertified setting)
    if (canonical === 'tomatoes') {
        const isCertified = features?.rotten_tomatoes_critics_certified || features?.rottenTomatoesCriticsCertified;
        const allowCertified = settings ? settings.extras?.tc === true : true;
        let assetName = 'Rotten_Tomatoes.png';
        if (allowCertified && isCertified) {
            assetName = 'rotten-tomatoes-certified.png';
        } else if (score0to100 < 60 && score0to100 > 0) {
            assetName = 'Rotten_Tomatoes_rotten.png';
        }

        return {
            assetName,
            className: 'icon-rt',
            displayName,
            formattedText: formatted.text,
            numeric0to10: formatted.numeric0to10
        };
    }

    // 3. Rotten Tomatoes Audience (Popcorn, honors enableWebExtraRottenVerified setting)
    if (canonical === 'popcorn') {
        const isAudienceCertified = features?.rotten_tomatoes_users_certified || features?.rottenTomatoesUsersCertified;
        const allowAudienceCertified = settings ? settings.extras?.rv === true : true;
        let assetName = 'Rotten_Tomatoes_positive_audience.png';
        if (allowAudienceCertified && isAudienceCertified) {
            assetName = 'roten_tomatoes_ver.png';
        } else if (score0to100 < 60 && score0to100 > 0) {
            assetName = 'Rotten_Tomatoes_negative_audience.png';
        }

        return {
            assetName,
            className: 'icon-rt-aud',
            displayName,
            formattedText: formatted.text,
            numeric0to10: formatted.numeric0to10
        };
    }

    // 4. Metacritic & Metacritic Must-See (honors enableWebExtraMetacriticMustSee setting)
    if (canonical === 'metacritic') {
        const isMustSee = features?.metacritic_must_see || features?.metacriticMustSee;
        const allowMustSee = settings ? settings.extras?.mc === true : true;
        const assetName = allowMustSee && isMustSee ? 'metacriticms.png' : 'Metacritic.png';
        return {
            assetName,
            className: allowMustSee && isMustSee ? 'icon-metacritic-ms' : 'icon-metacritic',
            displayName: allowMustSee && isMustSee ? 'Metacritic Must-See' : displayName,
            formattedText: formatted.text,
            numeric0to10: formatted.numeric0to10
        };
    }

    // 5. Metacritic User
    if (canonical === 'metacriticuser') {
        return {
            assetName: 'mus2.png',
            className: 'icon-metacritic-user',
            displayName,
            formattedText: formatted.text,
            numeric0to10: formatted.numeric0to10
        };
    }

    // 6. Direct Provider Asset Mappings
    const directAssetMap = {
        tmdb: { asset: 'TMDB.png', class: 'icon-tmdb' },
        trakt: { asset: 'Trakt.png', class: 'icon-trakt' },
        letterboxd: { asset: 'letterboxd.png', class: 'icon-letterboxd' },
        simkl: { asset: 'simkl.png', class: 'icon-simkl' },
        myanimelist: { asset: 'mal.png', class: 'icon-mal' },
        anilist: { asset: 'anilist.png', class: 'icon-anilist' },
        kinopoisk: { asset: 'kinopoisk.png', class: 'icon-kinopoisk' },
        senscritique: { asset: 'senscritique.png', class: 'icon-senscritique' },
        allocine_critics: { asset: 'allocine.png', class: 'icon-allocine' },
        allocine_users: { asset: 'allocine.png', class: 'icon-allocine-users' },
        betaseries: { asset: 'betaseries.png', class: 'icon-betaseries' },
        rogerebert: { asset: 'Roger_Ebert.png', class: 'icon-rogerebert' },
        tvmaze: { asset: 'tvmaze.png', class: 'icon-tvmaze' },
        mdblist: { asset: 'mdblist.svg', class: 'icon-mdblist' },
        whatson: { asset: 'whatson.png', class: 'icon-whatson' }
    };

    if (directAssetMap[canonical]) {
        const item = directAssetMap[canonical];
        return {
            assetName: item.asset,
            className: item.class,
            displayName,
            formattedText: formatted.text,
            numeric0to10: formatted.numeric0to10
        };
    }

    // Default generic fallback
    return {
        assetName: null,
        className: 'icon-default',
        displayName,
        formattedText: formatted.text,
        numeric0to10: formatted.numeric0to10
    };
}

/**
 * Parses a comma-, semicolon-, or newline-separated string of source names
 * into a deduplicated list of lowercase strings.
 *
 * @param {string} raw - Raw delimited string
 * @returns {Array<string>} Unique list of parsed sources
 */
export function parseSourcesList(raw) {
    if (!raw) return [];
    const parts = String(raw)
        .split(/[\n,;]+/)
        .map((x) => (x || '').trim().toLowerCase())
        .filter(Boolean);

    const seen = Object.create(null);
    const out = [];
    for (const p of parts) {
        if (!seen[p]) {
            seen[p] = true;
            out.push(p);
        }
    }
    return out;
}

/**
 * Normalizes raw server WebClientSettings response into a structured configuration object.
 * Matches Jellyfin Web's WebUiInjector configuration parser.
 *
 * @param {Object} [cfg] - Raw settings object from /Plugins/MdbListRatings/WebClientSettings
 * @returns {Object} Normalized settings object
 */
export function normalizeWebClientSettings(cfg = {}) {
    const rawMode = cfg?.webAllRatingsMode || cfg?.WebAllRatingsMode;
    const mode =
        (typeof rawMode === 'number' && rawMode === 1) || String(rawMode).toLowerCase() === 'custom' ? 'custom' : 'all';

    const orderRaw = cfg?.webAllRatingsOrderCsv || cfg?.WebAllRatingsOrderCsv || cfg?.webAllRatingsOrder || '';
    const order = parseSourcesList(orderRaw);

    const awardKeysRaw = cfg?.webAwardKeysCsv || cfg?.WebAwardKeysCsv || '';
    const awardKeys = parseSourcesList(awardKeysRaw);

    return {
        enabled: cfg?.enableWebAllRatingsFromCache !== false,
        mode,
        order,
        clickable: Boolean(cfg?.enableWebClickableRatingIcons ?? cfg?.EnableWebClickableRatingIcons ?? false),
        top250: Boolean(cfg?.enableImdbTop250Icon ?? cfg?.EnableImdbTop250Icon ?? false),
        extras: {
            tc: Boolean(cfg?.enableWebExtraTomatoesCertified ?? cfg?.EnableWebExtraTomatoesCertified ?? false),
            rv: Boolean(cfg?.enableWebExtraRottenVerified ?? cfg?.EnableWebExtraRottenVerified ?? false),
            mc: Boolean(cfg?.enableWebExtraMetacriticMustSee ?? cfg?.EnableWebExtraMetacriticMustSee ?? false),
            al: Boolean(cfg?.enableWebExtraAniList ?? cfg?.EnableWebExtraAniList ?? false)
        },
        awards: {
            enabled: Boolean(cfg?.enableWebAwardBadges ?? cfg?.EnableWebAwardBadges ?? true),
            keys: awardKeys,
            nominations: Boolean(cfg?.enableWebAwardNominationsBadge ?? cfg?.EnableWebAwardNominationsBadge ?? false)
        }
    };
}

/**
 * Deduplicates ratings by equivalent provider family (e.g. IMDb vs WhatsOn IMDb vs Simkl IMDb).
 * Preserves the one with the highest vote count, or first occurrence if votes are tied/missing.
 * Matches Jellyfin Web WebUiInjector deduplication behavior.
 *
 * @param {Array} ratings - Raw ratings array from API response
 * @returns {Array} Deduplicated ratings array
 */
export function dedupeEquivalentRatings(ratings) {
    const input = Array.isArray(ratings) ? ratings : [];
    const bestByFamily = Object.create(null);
    const familyOrder = [];

    for (const r of input) {
        if (!r) continue;
        const rawSource = r.source || r.Source;
        if (!rawSource) continue;

        const family = normalizeSourceKey(rawSource);
        const existing = bestByFamily[family];

        if (!existing) {
            bestByFamily[family] = r;
            familyOrder.push(family);
            continue;
        }

        // Compare votes: known positive vote count beats unknown (-1)
        const existingVotes = Number(existing.votes ?? existing.Votes ?? -1);
        const candidateVotes = Number(r.votes ?? r.Votes ?? -1);
        const ev = Number.isFinite(existingVotes) ? existingVotes : -1;
        const cv = Number.isFinite(candidateVotes) ? candidateVotes : -1;

        if (cv > ev) {
            bestByFamily[family] = r;
        }
    }

    const result = [];
    for (const family of familyOrder) {
        const winner = bestByFamily[family];
        if (winner) {
            result.push(winner);
        }
    }

    return result;
}

/**
 * Filters and orders ratings according to user configuration from server WebClientSettings.
 *
 * If mode is 'custom', only providers specified in settings.order are returned, in that order.
 * If mode is 'all', all deduplicated providers are returned.
 *
 * @param {Array} ratings - Raw ratings array from API response
 * @param {Object} [settings] - Normalized WebClientSettings from normalizeWebClientSettings()
 * @returns {Array} Filtered and ordered ratings array
 */
export function filterAndOrderRatings(ratings, settings = null) {
    // 1. Always deduplicate equivalent providers first (e.g. whatson_imdb vs imdb)
    const deduped = dedupeEquivalentRatings(ratings);

    // 2. If settings are not in custom mode or no order is specified, return deduped list
    if (!settings || settings.mode !== 'custom' || !Array.isArray(settings.order) || settings.order.length === 0) {
        return deduped;
    }

    // 3. In custom mode, build a map by canonical family
    const familyMap = Object.create(null);
    for (const r of deduped) {
        const rawSource = r.source || r.Source;
        if (!rawSource) continue;
        const family = normalizeSourceKey(rawSource);
        if (!familyMap[family]) {
            familyMap[family] = r;
        }
    }

    // 4. Extract ratings strictly following the user's custom order
    const ordered = [];
    const usedFamilies = Object.create(null);

    for (const orderKey of settings.order) {
        const requestedFamily = normalizeSourceKey(orderKey);
        if (requestedFamily && familyMap[requestedFamily] && !usedFamilies[requestedFamily]) {
            ordered.push(familyMap[requestedFamily]);
            usedFamilies[requestedFamily] = true;
        }
    }

    return ordered;
}

/**
 * ============================================================================
 * Provider Link Resolution & Deep-Linking Helpers
 * ============================================================================
 * Matches Jellyfin Web WebUiInjector external URL creation for rating icons.
 * Resolves destination URLs across IMDb, TMDb, Trakt, Rotten Tomatoes,
 * Metacritic, Letterboxd, Simkl, MyAnimeList, AniList, Kinopoisk, and WhatsOn.
 * ============================================================================
 */

/**
 * Safely tests whether a given string is comprised entirely of numeric digits.
 *
 * @param {*} s - Value to test
 * @returns {boolean} True if string contains only numeric digits
 */
export function isDigitsOnly(s) {
    // Return false for null, undefined, or empty values
    if (s === null || s === undefined) return false;

    // Test for continuous numeric digits
    return /^[0-9]+$/.test(String(s).trim());
}

/**
 * Normalizes leading slashes on URL path segments.
 *
 * @param {*} p - Raw path or full URL
 * @returns {string|null} Normalized path with single leading slash or full URL
 */
export function normalizeLeadingSlash(p) {
    // Guard against blank or invalid parameters
    if (p === undefined || p === null) return null;

    let s = String(p).trim();
    if (!s) return null;

    // Retain absolute protocol links untouched
    if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;

    // Ensure leading single slash exists
    if (s[0] !== '/') s = '/' + s;
    return s;
}

/**
 * Builds the context buildProviderHref needs: which kind of page to link to, the IDs, and the
 * season and episode numbers.
 *
 * The type comes from the Jellyfin item, because MDBList's cached data doesn't include it
 * (Jellyfin Web's WebUiInjector also reads it from the item). Without the type, every item
 * was linked as a movie, so TMDb, Trakt and Metacritic links for shows, seasons and episodes
 * opened a different title or a "not found" page.
 *
 * Season and episode links need the show's IDs. MDBList caches the show's IDs for seasons and
 * episodes; a season's or episode's own provider IDs are not the show's, so they are not used.
 *
 * @param {Object|null} item - Jellyfin item (Type, IndexNumber, ParentIndexNumber, ProviderIds), or null if unknown
 * @param {Object} [cachedIds] - IDs from MDBList's cache: { imdb, tmdb }
 * @returns {{ ids: { imdb: string|null, tmdb: (string|number|null) }, contentType: string, seasonNumber: (number|null), episodeNumber: (number|null) }}
 */
export function buildLinkContext(item, cachedIds = {}) {
    const present = (v) => (v === undefined || v === null || v === '' ? null : v);
    const type = item && item.Type ? String(item.Type) : '';

    let contentType = 'movie';
    if (type === 'Series') contentType = 'show';
    else if (type === 'Season') contentType = 'season';
    else if (type === 'Episode') contentType = 'episode';

    const isPartOfShow = contentType === 'season' || contentType === 'episode';
    const ownIds = (!isPartOfShow && item && item.ProviderIds) || {};
    const cached = cachedIds || {};

    let seasonNumber = null;
    if (contentType === 'episode') seasonNumber = present(item.ParentIndexNumber);
    else if (contentType === 'season') seasonNumber = present(item.IndexNumber);

    return {
        ids: {
            imdb: present(cached.imdb) || present(ownIds.Imdb) || present(ownIds.imdb),
            tmdb: present(cached.tmdb) || present(ownIds.Tmdb) || present(ownIds.tmdb)
        },
        contentType,
        seasonNumber,
        episodeNumber: contentType === 'episode' ? present(item.IndexNumber) : null
    };
}

/**
 * Resolves an external provider page URL for a given rating item and metadata context.
 * Faithfully mirrors the URL resolver implementation in Jellyfin Web Client WebUiInjector.
 *
 * @param {string} source - Raw or canonical provider source name
 * @param {Object} rating - Rating item containing provider metadata and optional direct URL
 * @param {Object} [context] - Context containing IDs (imdb, tmdb), content type, and season/episode info
 * @returns {string|null} Destination URL or null if unavailable
 */
export function buildProviderHref(source, rating, context = {}) {
    try {
        // Resolve canonical source key using centralized alias directory
        const canonical = normalizeSourceKey(source);

        // Extract identifier mappings from context
        const ids = context?.ids || {};
        const imdbId = ids.imdb || ids.Imdb || context?.imdbId || null;
        const tmdbId = ids.tmdb || ids.Tmdb || context?.tmdbId || null;

        // Extract raw URL string from rating item
        const rawUrl = rating ? rating.url || rating.Url : null;
        const normalizedUrl = normalizeLeadingSlash(rawUrl);

        // Content type formatting helpers
        const contentType = String(context?.contentType || '').toLowerCase();
        const isTvContent = ['show', 'series', 'season', 'episode'].indexOf(contentType) !== -1;
        const seasonNumber = context?.seasonNumber;
        const episodeNumber = context?.episodeNumber;

        // --------------------------------------------------------------------
        // 1. IMDb URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'imdb') {
            // Prioritize raw direct provider URL if available
            if (rawUrl) {
                const s = String(rawUrl).trim();
                if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) {
                    return s;
                }
            }
            // Construct canonical IMDb title link using resolved IMDb ID
            if (imdbId) {
                return `https://www.imdb.com/title/${String(imdbId).trim()}/`;
            }
            return null;
        }

        // --------------------------------------------------------------------
        // 2. TVmaze URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'tvmaze') {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (!s) return null;
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            if (s.indexOf('/') === 0) return `https://www.tvmaze.com${s}`;
            return `https://www.tvmaze.com/${s}`;
        }

        // --------------------------------------------------------------------
        // 3. The Movie Database (TMDb) URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'tmdb') {
            // Direct URL path fallback
            if (rawUrl) {
                const s = String(rawUrl).trim();
                if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
                if (s.indexOf('/') === 0) return `https://www.themoviedb.org${s}`;
            }

            // Structured fallback using TMDb numeric ID and media hierarchy
            if (tmdbId) {
                // Episode-level deep link
                if (contentType === 'episode' && seasonNumber != null && episodeNumber != null) {
                    return `https://www.themoviedb.org/tv/${String(tmdbId).trim()}/season/${String(seasonNumber).trim()}/episode/${String(episodeNumber).trim()}`;
                }
                // Season-level deep link
                if (contentType === 'season' && seasonNumber != null) {
                    return `https://www.themoviedb.org/tv/${String(tmdbId).trim()}/season/${String(seasonNumber).trim()}`;
                }
                // Series vs Movie link resolution
                const kind = contentType === 'show' || contentType === 'series' ? 'tv' : 'movie';
                return `https://www.themoviedb.org/${kind}/${String(tmdbId).trim()}`;
            }
            return null;
        }

        // --------------------------------------------------------------------
        // 4. Trakt URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'trakt') {
            // Direct URL path check
            if (rawUrl) {
                const s = String(rawUrl).trim();
                if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
                if (s.indexOf('/') === 0) return `https://trakt.tv${s}`;
            }

            // Trakt accepts IMDb IDs for title and episode lookups
            if (imdbId) {
                const cleanImdb = String(imdbId).trim();
                if (contentType === 'episode' && seasonNumber != null && episodeNumber != null) {
                    return `https://trakt.tv/shows/${cleanImdb}/seasons/${String(seasonNumber).trim()}/episodes/${String(episodeNumber).trim()}`;
                }
                if (contentType === 'season' && seasonNumber != null) {
                    return `https://trakt.tv/shows/${cleanImdb}/seasons/${String(seasonNumber).trim()}`;
                }
                const kind = contentType === 'show' || contentType === 'series' ? 'shows' : 'movies';
                return `https://trakt.tv/${kind}/${cleanImdb}`;
            }
            return null;
        }

        // --------------------------------------------------------------------
        // 5. Rotten Tomatoes (Critics & Audience Popcorn)
        // --------------------------------------------------------------------
        if (canonical === 'tomatoes' || canonical === 'popcorn') {
            if (!normalizedUrl || isDigitsOnly(rawUrl) || isDigitsOnly(normalizedUrl.replace(/^\/+/, ''))) return null;
            if (normalizedUrl.indexOf('http://') === 0 || normalizedUrl.indexOf('https://') === 0) {
                return normalizedUrl;
            }
            return `https://www.rottentomatoes.com${normalizedUrl}`;
        }

        // --------------------------------------------------------------------
        // 6. Metacritic (Critics, Users, Must-See)
        // --------------------------------------------------------------------
        if (canonical === 'metacritic' || canonical === 'metacriticuser' || canonical === 'metacriticms') {
            if (!normalizedUrl || isDigitsOnly(rawUrl) || isDigitsOnly(normalizedUrl.replace(/^\/+/, ''))) return null;
            if (normalizedUrl.indexOf('http://') === 0 || normalizedUrl.indexOf('https://') === 0) {
                return normalizedUrl;
            }
            // Preserve explicit movie or tv paths
            if (normalizedUrl.indexOf('/movie/') === 0 || normalizedUrl.indexOf('/tv/') === 0) {
                return `https://www.metacritic.com${normalizedUrl}`;
            }
            // Infer route prefix from media content type (seasons and episodes also live under /tv/)
            const prefix = isTvContent ? '/tv' : '/movie';
            return `https://www.metacritic.com${prefix}${normalizedUrl}`;
        }

        // --------------------------------------------------------------------
        // 7. Letterboxd URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'letterboxd') {
            if (!normalizedUrl || isDigitsOnly(rawUrl) || isDigitsOnly(normalizedUrl.replace(/^\/+/, ''))) return null;
            if (normalizedUrl.indexOf('http://') === 0 || normalizedUrl.indexOf('https://') === 0) {
                return normalizedUrl;
            }
            return `https://letterboxd.com${normalizedUrl}`;
        }

        // --------------------------------------------------------------------
        // 8. Simkl URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'simkl') {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            return null;
        }

        // --------------------------------------------------------------------
        // 9. MyAnimeList (MAL) URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'myanimelist') {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            if (isDigitsOnly(s)) return `https://myanimelist.net/anime/${s}`;
            return null;
        }

        // --------------------------------------------------------------------
        // 10. AniList URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'anilist') {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            if (isDigitsOnly(s)) return `https://anilist.co/anime/${s}`;
            return null;
        }

        // --------------------------------------------------------------------
        // 11. Kinopoisk URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'kinopoisk') {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            if (isDigitsOnly(s)) return `https://www.kinopoisk.ru/film/${s}/`;
            return null;
        }

        // --------------------------------------------------------------------
        // 12. WhatsOn French Providers (SensCritique, AlloCine, BetaSeries)
        // --------------------------------------------------------------------
        if (
            canonical === 'senscritique' ||
            canonical === 'allocine_critics' ||
            canonical === 'allocine_users' ||
            canonical === 'betaseries'
        ) {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (!s) return null;
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            const cleanPath = s.replace(/^\/+/, '');
            if (canonical === 'senscritique') return `https://www.senscritique.com/${cleanPath}`;
            if (canonical === 'allocine_critics' || canonical === 'allocine_users')
                return `https://www.allocine.fr/${cleanPath}`;
            if (canonical === 'betaseries') return `https://www.betaseries.com/${cleanPath}`;
            return null;
        }

        // --------------------------------------------------------------------
        // 13. Roger Ebert Reviews URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'rogerebert') {
            if (!rawUrl) return null;
            const s = String(rawUrl).trim();
            if (!s) return null;
            if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
            const cleanPath = s.replace(/^\/+/, '');
            if (!cleanPath) return null;
            return `https://www.rogerebert.com/reviews/${cleanPath}`;
        }

        // --------------------------------------------------------------------
        // 14. MDBList Aggregator URL Builder
        // --------------------------------------------------------------------
        if (canonical === 'mdblist') {
            if (rawUrl) {
                const s = String(rawUrl).trim();
                if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s;
                if (s.indexOf('/') === 0) return `https://mdblist.com${s}`;
            }
            // mdblist.com has /movie/<IMDb id> and /show/<IMDb id> (both redirect to the title's page);
            // /item/ is not a page. Seasons and episodes link to their show (the IDs are the show's).
            if (imdbId) {
                const kind = isTvContent ? 'show' : 'movie';
                return `https://mdblist.com/${kind}/${String(imdbId).trim()}`;
            }
            return null;
        }

        return null;
    } catch (e) {
        // Fallback gracefully on parsing errors
        return null;
    }
}
