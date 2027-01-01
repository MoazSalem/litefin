import { api } from '../../api/index.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { createBecauseWatchedLoader, createSerialQueue, BYW_ROW_ID_PREFIX, clampRowCount, RECO_ROW_ID_PREFIX } from '../../utils/BecauseYouWatched.js';
import { createTasteProfileProvider, createTasteRowLoader, TASTE_KINDS, TASTE_PREF_KEYS, TASTE_HEADER_KEYS, TASTE_TITLE_KEYS } from '../../utils/TasteRecommendations.js';
import { log } from './HomeConfig.js';

export const RecommendationRows = {
    /**
     * Builds the recommendation rows: "Because you watched" plus the optional
     * actor / director / studio / genre rows. They share one set of excluded ids
     * and one serial queue, so no title appears in two rows, and one request
     * for recent plays. Row titles name the chosen source, so they are filled
     * in when the fetch resolves.
     *
     * @param {number} homeRowLimit
     * @returns {RowDescriptor[]}
     * @private
     */
    _getRecommendationDescriptors(homeRowLimit) {
        // --------------------------------------------------------------------
        // Master recommendation switch: if disabled, skip all recommendation rows completely
        // --------------------------------------------------------------------
        if (storage.getItem('pref:enableRecommendationRows') !== 'true') return [];

        const bywEnabled = storage.getItem('pref:becauseYouWatched') === 'true';
        const rowCount = clampRowCount(storage.getItem('pref:recommendationRowCount'));
        const tasteKinds = TASTE_KINDS.filter((kind) => storage.getItem(TASTE_PREF_KEYS[kind]) === 'true');
        if (!bywEnabled && tasteKinds.length === 0) return [];

        const exclude = new Set();
        const queue = createSerialQueue();
        const onError = (msg, err) => log.warn(msg, err);

        let playedPromise = null;
        const getPlayed = () => {
            if (!playedPromise) {
                // Query recently played history to feed recommendation algorithms.
                // Clear cached promise on failure so subsequent row retries can re-fetch.
                playedPromise = api
                    .getItems({
                        Filters: 'IsPlayed',
                        SortBy: 'DatePlayed',
                        SortOrder: 'Descending',
                        IncludeItemTypes: 'Movie,Episode',
                        Fields: 'SeriesId,SeriesName',
                        Limit: 60
                    })
                    .then((res) => res?.Items || [])
                    .catch((err) => {
                        playedPromise = null;
                        throw err;
                    });
            }
            return playedPromise;
        };

        const descriptors = [];

        if (bywEnabled) {
            const bywCount = rowCount;
            const loadBywRow = createBecauseWatchedLoader({
                getPlayed,
                getSimilar: async (id) => {
                    const res = await api.getSimilar(id, {
                        Limit: homeRowLimit + 6,
                        IncludeItemTypes: 'Movie,Series',
                        Fields: 'PrimaryImageAspectRatio,UserData'
                    });
                    return res?.Items || [];
                },
                onError,
                exclude,
                queue
            });

            for (let i = 0; i < bywCount; i++) {
                descriptors.push({
                    id: `${BYW_ROW_ID_PREFIX}${i + 1}`,
                    title: i18n.t('HeaderBecauseYouWatched'),
                    priority: 2,
                    layout: 'portrait',
                    cardType: 'poster',
                    contextType: 'suggestion',
                    fetchFn: async function () {
                        const row = await loadBywRow(i);
                        if (!row) return null;
                        this.title = i18n.t('SimilarTo', [row.sourceName]);
                        return row.items.slice(0, homeRowLimit);
                    }
                });
            }
        }

        if (tasteKinds.length > 0) {
            // Request canonical metadata fields including StudioItems for robust multi-server compatibility
            const detailFields = 'People,Studios,StudioItems,Genres,GenreItems,PrimaryImageAspectRatio';
            const tasteExclude = new Set();
            const getProfile = createTasteProfileProvider({
                getPlayed,
                getDetails: async (ids) => {
                    const res = await api.getItems({
                        Ids: ids.join(','),
                        Limit: ids.length,
                        SortBy: 'SortName',
                        Fields: detailFields
                    });
                    return res?.Items || [];
                },
                getFavorites: async () => {
                    const res = await api.getItems({
                        Filters: 'IsFavorite',
                        IncludeItemTypes: 'Movie,Series',
                        Limit: 20,
                        Fields: detailFields
                    });
                    return res?.Items || [];
                },
                exclude: tasteExclude,
                onError
            });

            const fetchByKind = async (kind, source) => {
                const params = {
                    IncludeItemTypes: 'Movie,Series',
                    Filters: 'IsUnplayed',
                    SortBy: 'Random',
                    // A wide pool: earlier rows claim titles, and a narrow pool (one director or studio)
                    // would otherwise drop below the minimum depending on which random titles they took.
                    Limit: homeRowLimit * 2 + 10,
                    Fields: 'PrimaryImageAspectRatio,UserData'
                };
                if (kind === 'actor' || kind === 'director') {
                    params.PersonIds = source.id;
                    params.PersonTypes = kind === 'actor' ? 'Actor' : 'Director';
                } else if (kind === 'studio') {
                    params.StudioIds = source.id;
                } else {
                    params.Genres = source.name;
                }
                const res = await api.getItems(params);
                return res?.Items || [];
            };

            // Taste rows only skip titles you already watched. They deliberately do not claim titles from
            // each other or from Because You Watched: rows load lazily in scroll order, and claiming made
            // a small pool (one director or studio) appear or vanish depending on what loaded first.
            const loadTasteRow = createTasteRowLoader({
                getProfile,
                fetchByKind,
                exclude: tasteExclude,
                claimTitles: false,
                queue,
                onError,
                rowLimit: homeRowLimit,
                onTrace: (msg) => log.info(`Recommendations ${msg}`)
            });

            for (const kind of tasteKinds) {
                for (let i = 0; i < rowCount; i++) {
                    descriptors.push({
                        id: `${RECO_ROW_ID_PREFIX}${kind}-${i + 1}`,
                        title: i18n.t(TASTE_HEADER_KEYS[kind]),
                        priority: 2,
                        layout: 'portrait',
                        cardType: 'poster',
                        contextType: 'suggestion',
                        fetchFn: async function () {
                            const row = await loadTasteRow(kind, i);
                            if (!row) return null;
                            this.title = i18n.t(TASTE_TITLE_KEYS[kind], [row.sourceName]);
                            return row.items.slice(0, homeRowLimit);
                        }
                    });
                }
            }
        }

        return descriptors;
    }
};
