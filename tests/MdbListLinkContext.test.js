import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { buildLinkContext, buildProviderHref } from '../src/plugins/installed/mdblist-ratings/ratingsFormatter.js';

/**
 * ============================================================================
 * MDBList Rating Links: Item Type Test Suite
 * ============================================================================
 * MDBList's cached data (CachedByItemId) has the IDs but not the item type.
 * Litefin only fetched the Jellyfin item when an ID was missing, so most items
 * were linked as movies: TMDb, Trakt and Metacritic links for shows, seasons
 * and episodes opened a different title or a "not found" page.
 *
 * The link context now comes from the item's type, and season and episode
 * links use the show's IDs from MDBList's cache.
 * ============================================================================
 */

// Breaking Bad: TMDb TV id 1396, IMDb tt0903747. Fight Club: TMDb movie id 550, IMDb tt0137523.
const SHOW_IDS = { imdb: 'tt0903747', tmdb: 1396 };

const SERIES = { Id: 'series1', Type: 'Series', ProviderIds: { Imdb: 'tt0903747', Tmdb: '1396' } };
const SEASON = { Id: 'season2', Type: 'Season', IndexNumber: 2, ProviderIds: { Tmdb: '3573' } };
const EPISODE = {
    Id: 'episode5',
    Type: 'Episode',
    ParentIndexNumber: 2,
    IndexNumber: 5,
    ProviderIds: { Imdb: 'tt1232248', Tmdb: '62096' }
};
const MOVIE = { Id: 'movie1', Type: 'Movie', ProviderIds: { Imdb: 'tt0137523', Tmdb: '550' } };

const href = (source, rating, item, cachedIds) => buildProviderHref(source, rating, buildLinkContext(item, cachedIds));

test('buildLinkContext: maps Jellyfin item types to link types', () => {
    assert.equal(buildLinkContext(SERIES, SHOW_IDS).contentType, 'show');
    assert.equal(buildLinkContext(SEASON, SHOW_IDS).contentType, 'season');
    assert.equal(buildLinkContext(EPISODE, SHOW_IDS).contentType, 'episode');
    assert.equal(buildLinkContext(MOVIE, {}).contentType, 'movie');
    // Unknown item (fetch failed): previous behaviour
    assert.equal(buildLinkContext(null, {}).contentType, 'movie');
});

test('buildLinkContext: season and episode numbers, including season 0 (Specials)', () => {
    const ep = buildLinkContext(EPISODE, SHOW_IDS);
    assert.equal(ep.seasonNumber, 2);
    assert.equal(ep.episodeNumber, 5);

    const season = buildLinkContext(SEASON, SHOW_IDS);
    assert.equal(season.seasonNumber, 2);
    assert.equal(season.episodeNumber, null);

    const specials = buildLinkContext({ Id: 's0', Type: 'Season', IndexNumber: 0 }, SHOW_IDS);
    assert.equal(specials.seasonNumber, 0);

    const series = buildLinkContext(SERIES, SHOW_IDS);
    assert.equal(series.seasonNumber, null);
    assert.equal(series.episodeNumber, null);
});

test('buildLinkContext: seasons and episodes use the show IDs from the cache, never their own', () => {
    assert.deepEqual(buildLinkContext(EPISODE, SHOW_IDS).ids, { imdb: 'tt0903747', tmdb: 1396 });
    assert.deepEqual(buildLinkContext(SEASON, SHOW_IDS).ids, { imdb: 'tt0903747', tmdb: 1396 });
    // No cached IDs: no ID rather than the episode's own (wrong-level) ID
    assert.deepEqual(buildLinkContext(EPISODE, {}).ids, { imdb: null, tmdb: null });
});

test("buildLinkContext: movies and shows fall back to the item's own IDs when the cache has none", () => {
    assert.deepEqual(buildLinkContext(MOVIE, {}).ids, { imdb: 'tt0137523', tmdb: '550' });
    assert.deepEqual(buildLinkContext(MOVIE, { tmdb: 551 }).ids, { imdb: 'tt0137523', tmdb: 551 });
    assert.deepEqual(buildLinkContext(SERIES, null).ids, { imdb: 'tt0903747', tmdb: '1396' });
});

test('Rating links for a series open TV pages', () => {
    assert.equal(href('tmdb', {}, SERIES, SHOW_IDS), 'https://www.themoviedb.org/tv/1396');
    assert.equal(href('trakt', {}, SERIES, SHOW_IDS), 'https://trakt.tv/shows/tt0903747');
    assert.equal(
        href('metacritic', { url: '/breaking-bad' }, SERIES, SHOW_IDS),
        'https://www.metacritic.com/tv/breaking-bad'
    );
    assert.equal(href('imdb', {}, SERIES, SHOW_IDS), 'https://www.imdb.com/title/tt0903747/');
    assert.equal(href('mdblist', {}, SERIES, SHOW_IDS), 'https://mdblist.com/show/tt0903747');
});

test('Rating links for a season and an episode open the show’s season and episode pages', () => {
    assert.equal(href('tmdb', {}, SEASON, SHOW_IDS), 'https://www.themoviedb.org/tv/1396/season/2');
    assert.equal(href('trakt', {}, SEASON, SHOW_IDS), 'https://trakt.tv/shows/tt0903747/seasons/2');
    assert.equal(href('tmdb', {}, EPISODE, SHOW_IDS), 'https://www.themoviedb.org/tv/1396/season/2/episode/5');
    assert.equal(href('trakt', {}, EPISODE, SHOW_IDS), 'https://trakt.tv/shows/tt0903747/seasons/2/episodes/5');
    // Metacritic and mdblist.com have no season or episode pages: link to the show's TV page
    assert.equal(
        href('metacritic', { url: '/breaking-bad' }, SEASON, SHOW_IDS),
        'https://www.metacritic.com/tv/breaking-bad'
    );
    assert.equal(
        href('metacritic', { url: '/breaking-bad' }, EPISODE, SHOW_IDS),
        'https://www.metacritic.com/tv/breaking-bad'
    );
    assert.equal(href('mdblist', {}, SEASON, SHOW_IDS), 'https://mdblist.com/show/tt0903747');
    assert.equal(href('mdblist', {}, EPISODE, SHOW_IDS), 'https://mdblist.com/show/tt0903747');
});

test('Rating links for a movie', () => {
    const ids = { imdb: 'tt0137523', tmdb: 550 };
    assert.equal(href('tmdb', {}, MOVIE, ids), 'https://www.themoviedb.org/movie/550');
    assert.equal(href('trakt', {}, MOVIE, ids), 'https://trakt.tv/movies/tt0137523');
    assert.equal(href('metacritic', { url: '/fight-club' }, MOVIE, ids), 'https://www.metacritic.com/movie/fight-club');
    assert.equal(href('mdblist', {}, MOVIE, ids), 'https://mdblist.com/movie/tt0137523');
});

// ----------------------------------------------------------------------------
// getItemMetadata (the plugin itself), with its app imports stubbed
// ----------------------------------------------------------------------------

const STUBS = {
    'StorageService.js': 'export const storage = { getItem: () => null, setItem: () => {} };',
    'visibility.js': 'export function shouldShowScore() { return true; }',
    'AboutDeviceSpecs.js': 'export function openExternalUrl() {}'
};
register(
    'data:text/javascript,' +
        encodeURIComponent(`
const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    for (const name of Object.keys(STUBS)) {
        if (specifier.endsWith('/' + name)) {
            return { url: 'data:text/javascript,' + encodeURIComponent(STUBS[name]), shortCircuit: true };
        }
    }
    return next(specifier, context);
}`)
);

async function loadPlugin({ clickable, cache, items }) {
    const { default: base } = await import('../src/plugins/installed/mdblist-ratings/index.js');
    const plugin = Object.assign(Object.create(base), {
        _settings: null,
        _settingsPromise: null,
        _isServerAvailable: true,
        _awardsEnabledOnServer: true,
        log: { info() {}, warn() {}, debug() {} }
    });
    const getItemCalls = [];
    plugin.api = {
        serverUrl: 'http://server',
        serverPlugins: {
            call: async (path) => {
                if (path.startsWith('/Plugins/MdbListRatings/WebClientSettings')) {
                    return { enableWebClickableRatingIcons: clickable, enableWebAwardBadges: false };
                }
                if (path.startsWith('/Plugins/MdbListRatings/CachedByItemId')) return cache;
                return null;
            }
        },
        getItem: async (id) => {
            getItemCalls.push(id);
            return items[id];
        }
    };
    return { plugin, getItemCalls };
}

const CACHE = {
    hasCache: true,
    ids: { imdb: 'tt0903747', tmdb: 1396 },
    ratings: [{ source: 'tmdb', value: 8.9, score: 89 }]
};
const ITEMS = { series1: SERIES, episode5: EPISODE, movie1: MOVIE };

test('getItemMetadata: with links on, a series with both IDs cached is linked as a show', async () => {
    const { plugin, getItemCalls } = await loadPlugin({ clickable: true, cache: CACHE, items: ITEMS });
    const meta = await plugin.getItemMetadata('series1', null, false);

    assert.deepEqual(getItemCalls, ['series1'], 'fetches the item for its type even though both IDs are cached');
    assert.equal(meta.context.contentType, 'show');
    assert.equal(buildProviderHref('tmdb', {}, meta.context), 'https://www.themoviedb.org/tv/1396');
});

test('getItemMetadata: an episode is linked to the show’s episode page', async () => {
    const { plugin } = await loadPlugin({ clickable: true, cache: CACHE, items: ITEMS });
    const meta = await plugin.getItemMetadata('episode5', null, false);

    assert.equal(buildProviderHref('tmdb', {}, meta.context), 'https://www.themoviedb.org/tv/1396/season/2/episode/5');
});

test('getItemMetadata: uses an item the caller already has instead of fetching it', async () => {
    const { plugin, getItemCalls } = await loadPlugin({ clickable: true, cache: CACHE, items: ITEMS });
    const meta = await plugin.getItemMetadata('series1', null, false, SERIES);

    assert.deepEqual(getItemCalls, []);
    assert.equal(meta.context.contentType, 'show');
});

test('getItemMetadata: with links off and both IDs cached, no extra item request', async () => {
    const { plugin, getItemCalls } = await loadPlugin({ clickable: false, cache: CACHE, items: ITEMS });
    await plugin.getItemMetadata('series1', null, false);

    assert.deepEqual(getItemCalls, []);
});
