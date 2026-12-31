import { appearancesTitle, destroyPersonGrids, mountPersonGrid } from '../person/PersonGrids.js';
import { i18n } from '../../../utils/i18n.js';
import { compareText } from '../../../utils/TextCollation.js';
import CardRenderer from '../../../utils/CardRenderer.js';

function mountAppearances(page, container) {
    CardRenderer.clearCache();
    const { appearances, includeTypes } = page._buildAppearancesList();
    if (!appearances.length) return;
    return mountPersonGrid(page, container, 'appearances', appearances, {
        title: appearancesTitle(),
        gridClass: 'person-grid person-appearances-grid',
        limit: 100,
        showSeeMoreIfFull: true,
        moreUrl: `/library/all?personId=${page._personId}&personName=${encodeURIComponent(page._person?.Name || '')}&includeItemTypes=${includeTypes}`
    });
}

export const PersonWorks = {
    /**
     * Builds a filtered+sorted appearances list from this._items.
     * Shared between the initial render and tab switcher re-renders.
     *
     * @returns {{ appearances: object[], includeTypes: string }}
     */
    _buildAppearancesList() {
        const filter = this._selectedFilter; // 'all' | 'movie' | 'tv'

        // Helper: find character role for this person inside an item's People array
        const getRole = (item) => {
            if (this._roleMap && this._roleMap.has(item.Id)) {
                return this._roleMap.get(item.Id);
            }
            if (!item.People) return null;
            const person = item.People.find((p) => p.Id === this._personId);
            return person?.Role || null;
        };

        // Filter predicate matching active tab selection
        const matchesFilter = (item) => {
            if (!item) return false;
            if (filter === 'all') return item.Type === 'Movie' || item.Type === 'Series';
            if (filter === 'movie') return item.Type === 'Movie';
            if (filter === 'tv') return item.Type === 'Series';
            return false;
        };

        // Extract a sortable timestamp from available date fields
        const getItemDateScore = (item) => {
            const rawDate = item.PremiereDate || item.ReleaseDate;
            if (rawDate) {
                const parsed = new Date(rawDate).getTime();
                if (!isNaN(parsed)) return parsed;
            }
            // Fallback to ProductionYear if no precise date is present
            if (item.ProductionYear) {
                const yearParsed = new Date(`${item.ProductionYear}-01-01`).getTime();
                if (!isNaN(yearParsed)) return yearParsed;
            }
            return 0;
        };

        // Newest-first comparator with alphabetical tie-breaker
        const sortByDateDesc = (a, b) => {
            const diff = getItemDateScore(b) - getItemDateScore(a);
            return diff !== 0 ? diff : compareText(a.Name, b.Name);
        };

        // Build the final list: filter → sort → annotate with role + media type badge
        const appearances = this._items
            .filter(matchesFilter)
            .sort(sortByDateDesc)
            .map((item) => ({
                ...item,
                _roleName: getRole(item),
                // Badge tag drives the 'MOVIE' / 'SERIES' pill rendered by CardRenderer
                _mediaType: item.Type === 'Series' ? 'tv' : 'movie'
            }));

        let includeTypes = 'Movie,Series';
        if (filter === 'movie') includeTypes = 'Movie';
        if (filter === 'tv') includeTypes = 'Series';

        return { appearances, includeTypes };
    },

    /**
     * Phase 1 render — mounts the Appearances grid only.
     * Called immediately after items are fetched so the user can interact
     * while the (heavier) episodes grid is still pending.
     *
     * NOTE: Does NOT touch the episodes grid.  Episodes are mounted separately
     *       in _renderEpisodes() which is deferred to the next event loop tick.
     */
    _renderAppearances() {
        const worksContainer = this.$('#person-works');
        if (!worksContainer) return;

        // Destroy existing grid instances to prevent memory leaks on filter change
        destroyPersonGrids(this);
        worksContainer.innerHTML = '';

        mountAppearances(this, worksContainer);

        // Register focus chain for the appearances grid only (episodes not yet in DOM)
        this._registerWorkSections();
    },

    /**
     * Phase 2 render — mounts the Episodes grid.
     * Deferred to run after the loading overlay is dismissed and the appearances
     * grid is interactive, so the user is never blocked waiting for this.
     */
    _renderEpisodes() {
        const worksContainer = this.$('#person-works');
        if (!worksContainer) return;

        // Episodes are always shown regardless of the tab switcher filter
        const episodes = this._items.filter((i) => i.Type === 'Episode').slice(0, 100);

        if (episodes.length === 0) return;

        // Guard: avoid double-mounting if called again (e.g. from tab switcher)
        if (this._grids.episodes) {
            this._grids.episodes.destroy();
            delete this._grids.episodes;
        }

        // Mount Episodes grid (landscape, 5 per row, 10 shown with see-more)
        mountPersonGrid(this, worksContainer, 'episodes', episodes, {
            title: i18n.t('Episodes'),
            type: 'episode-primary',
            isLandscape: true,
            gridClass: 'person-grid landscape-grid person-episodes-grid',
            limit: 10,
            showSeeMoreIfFull: true,
            moreUrl: `/library/all?personId=${this._personId}&personName=${encodeURIComponent(this._person?.Name || '')}&includeItemTypes=Episode&viewModeIndex=2`
        });
    },

    /**
     * Full re-render triggered by the tab switcher (All / Movies / Series).
     * Re-builds appearances only (episodes grid is not affected by the filter)
     * then re-links the focus chain to reflect the new DOM state.
     */
    _renderWorks() {
        // Destroy and re-mount appearances; preserve episodes grid instance
        const episodesGrid = this._grids.episodes || null;

        const worksContainer = this.$('#person-works');
        if (!worksContainer) return;

        // Destroy appearances (and any other non-episode grids)
        Object.entries(this._grids).forEach(([key, comp]) => {
            if (key !== 'episodes') comp.destroy();
        });
        this._grids = episodesGrid ? { episodes: episodesGrid } : {};

        // Clear only the DOM nodes that belong to appearances
        // (remove everything then re-append episodes node if it exists)
        const episodesEl =
            episodesGrid?.el || worksContainer.querySelector('.person-episodes-grid')?.closest('.media-row-section');
        worksContainer.innerHTML = '';
        if (episodesEl && episodesEl.parentNode !== worksContainer) {
            // Re-attach episodes after clearing (it was detached by innerHTML reset)
            worksContainer.appendChild(episodesEl);
        }

        // Mount into the live document before moving the grid ahead of preserved episodes.
        const grid = mountAppearances(this, worksContainer);
        if (grid && episodesEl && worksContainer.contains(episodesEl)) {
            worksContainer.insertBefore(grid.el, episodesEl);
        }

        // Re-link the full focus navigation chain (appearances + episodes if present)
        this._registerWorkSections();
    },

    /**
     * Render Albums and Songs grids for a music artist.
     * Replaces the Movies/Shows/Episodes layout used for actors.
     * @param {Object[]} albums - MusicAlbum items from the API
     * @param {Object[]} songs  - Audio items from the API
     */
    _renderArtistWorks(albums, songs) {
        const worksContainer = this.$('#person-works');
        worksContainer.innerHTML = '';
        this._grids = {};

        const mountMusic = (key, items, label, type) => {
            if (!items.length) return;
            mountPersonGrid(this, worksContainer, key, items, {
                id: 'artist-' + key,
                title: i18n.t(label),
                type: 'square',
                limit: 10,
                moreUrl: `/library/all?personId=${this._personId}&personName=${encodeURIComponent(this._item?.Name || '')}&includeItemTypes=${type}`
            });
        };
        mountMusic('albums', albums, 'Albums', 'MusicAlbum');
        mountMusic('songs', songs, 'Songs', 'Audio');

        // Register focus sections for the music grids
        this._registerArtistSections();
    }
};
