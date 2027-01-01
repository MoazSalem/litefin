import { api } from '../../api/index.js';
import { storage } from '../../utils/StorageService.js';
import { i18n } from '../../utils/i18n.js';
import { getSeriesLastWatchedDates } from '../../utils/NextUpActivity.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { log } from './HomeConfig.js';

export function mergedResumeRow(page, homeRowLimit) {
    return {
        id: 'resume',
        title: i18n.t('HeaderContinueWatching'),
        priority: 1,
        layout: 'landscape',
        cardType: 'resume',
        contextType: 'resume',
        fetchFn: async () => {
            // ──────────────────────────────────────────────────────────
            // STAGE 0: Preference Parsing & Cutoff Computation
            // ──────────────────────────────────────────────────────────
            // Retrieve configured maximum inactivity cutoff limit for Next Up items.
            // If configured, shows whose parent series have been inactive longer than
            // this period must not be surfaced in the merged dashboard row.
            const maxDays = parseInt(storage.getItem('pref:nextUpMaxDays'), 10);
            const daysLimit = isNaN(maxDays) ? 365 : maxDays;
            // Include SeriesPrimaryImageTag and backdrop image tags so landscape cards have complete artwork metadata
            const mergedParams = {
                limit: homeRowLimit,
                // Append rating fields when card rating badges are enabled, so the merged
                // continue/next-up row already carries scores without an extra round-trip.
                fields: `Overview,SeriesPrimaryImageTag,SeriesThumbImageTag,ParentThumbImageTag,BackdropImageTags,ParentBackdropImageTags${storage.getItem('pref:cardRatingsEnabled') === 'true' ? ',CommunityRating,CriticRating' : ''}`
            };

            // Retrieve configured mark as watched threshold fraction and percentage
            const thresholdFraction = PlayerSettings.getWatchedThresholdFraction();
            const watchedThresholdPct = Math.round(thresholdFraction * 100);

            // Pass watched threshold percentage to companion plugin
            mergedParams.watchedThreshold = watchedThresholdPct;

            // Calculate cutoff threshold timestamp if a positive limit is enforced
            let cutoffIso = null;
            if (daysLimit > 0) {
                const cutoff = new Date();
                cutoff.setDate(cutoff.getDate() - daysLimit);
                cutoffIso = cutoff.toISOString();
                // Provide both casing formats to support Jellyfin and companion plugin routing conventions
                mergedParams.nextUpDateCutoff = cutoffIso;
                mergedParams.NextUpDateCutoff = cutoffIso;
            }

            // Try to query the custom server-side merged endpoint first to speed up load times
            try {
                log.info('Attempting to fetch pre-merged continue/next-up rows from Litefin plugin');

                // Consume the in-flight request fired by _fireRowPrefetch()
                // (parallel with Views) instead of issuing a new one.
                const preflight = page._consumePrefetch('merged');
                const response = await (preflight || api.getMergedRows(mergedParams));

                // Verify that response contains a valid Items array and no corrupted zero IDs.
                // Older or misconfigured server plugins can return Id: "0", which causes broken routes.
                const hasCorruptIds = response?.Items?.some((i) => !i.Id || i.Id === '0');
                if (response && Array.isArray(response.Items) && !hasCorruptIds) {
                    // Defensively filter items to ensure finished items and items exceeding watched threshold are excluded
                    const filteredPluginItems = response.Items.filter((item) => {
                        // Exclude invalid items and container folders
                        if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder) {
                            return false;
                        }

                        // Reconcile against recent authoritative playback stop state
                        page._reconcileItemWithLastStopped(item);

                        // Exclude items already marked as watched/played
                        if (item.UserData?.Played) {
                            return false;
                        }

                        // Exclude items that have reached or exceeded the configured watched threshold percentage
                        const positionTicks = item.UserData?.PlaybackPositionTicks || 0;
                        const runTimeTicks = item.RunTimeTicks || 0;
                        if (positionTicks > 0 && runTimeTicks > 0) {
                            const progress = positionTicks / runTimeTicks;
                            if (progress >= thresholdFraction) {
                                return false;
                            }
                        }

                        return true;
                    });

                    // Empty array from a healthy companion plugin means zero active items
                    // (e.g. after marking the last item played) — avoid firing legacy endpoints.
                    log.info('Successfully fetched and verified merged items from server-side Litefin plugin');
                    return filteredPluginItems.length > 0 ? filteredPluginItems : null;
                }

                if (hasCorruptIds) {
                    log.warn(
                        'Litefin plugin returned items with zero or missing IDs; falling back to client merge.'
                    );
                }
            } catch (err) {
                // Fall back to client-side merge if the plugin is not installed or returns an error
                log.warn(
                    'Litefin plugin endpoint failed or not installed. Falling back to client-side merge:',
                    err
                );
            }

            // ──────────────────────────────────────────────────────────
            // FALLBACK: Parallel Fetching of Base Data Lists
            // ──────────────────────────────────────────────────────────
            // We initiate simultaneous network requests for both in-progress items
            // and next-up show items to optimize load times and keep the UI highly
            // responsive under typical domestic network latency.
            const [resumeRes, nextUpRes] = await Promise.all([
                api.getResumeItems({ Limit: homeRowLimit }),
                (async () => {
                    const params = { Limit: homeRowLimit };

                    // If a valid cutoff constraint is present, pass it along as an ISO date string.
                    if (cutoffIso) {
                        params.NextUpDateCutoff = cutoffIso;
                    }
                    return api.getNextUp(params);
                })()
            ]);

            // Extract items list safely and tag them with a transient _isResume flag.
            // Filter out finished items and items that have reached the configured watched threshold.
            const resumeItems = (resumeRes?.Items || [])
                .filter((item) => {
                    // Defensive guard: Drop non-playable container folders
                    if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder) {
                        return false;
                    }

                    // Reconcile against recent authoritative playback stop state
                    page._reconcileItemWithLastStopped(item);

                    // Exclude items already marked as watched/played
                    if (item.UserData?.Played) {
                        return false;
                    }

                    // Exclude items that have reached or passed the configured watched threshold
                    const positionTicks = item.UserData?.PlaybackPositionTicks || 0;
                    const runTimeTicks = item.RunTimeTicks || 0;
                    if (positionTicks > 0 && runTimeTicks > 0) {
                        const progress = positionTicks / runTimeTicks;
                        if (progress >= thresholdFraction) {
                            return false;
                        }
                    }

                    return true;
                })
                .map((item) => ({
                    ...item,
                    _isResume: true
                }));

            const nextUpItems = (nextUpRes?.Items || [])
                .filter((item) => {
                    // Defensive guard: Drop non-playable container folders (e.g. Season/Series)
                    if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder)
                        return false;

                    // Reconcile against recent authoritative playback stop state
                    page._reconcileItemWithLastStopped(item);

                    // Drop items already watched or completed
                    if (item.UserData?.Played) return false;

                    // Filter out next-up items that have already been partially played,
                    // as those are already accounted for in the continue watching row list.
                    const position = item.UserData?.PlaybackPositionTicks || 0;
                    return position === 0;
                })
                .map((item) => ({
                    ...item,
                    _isResume: false
                }));

            // ──────────────────────────────────────────────────────────
            // STAGE 2: Fetching of Parent Show Activity Dates
            // ──────────────────────────────────────────────────────────
            // Because next-up episodes are unplayed by definition, their own
            // LastPlayedDate is null or undefined. To perform chronological
            // Plex-style sorting, we rank each series the way Jellyfin's own
            // Next Up (and the Litefin plugin) does: by when its furthest-watched
            // episode was played, so rewatching an earlier episode does not move
            // the series up. Series without a date fall back to DateCreated below.
            const seriesLastPlayedMap = await getSeriesLastWatchedDates(
                nextUpItems.map((item) => item.SeriesId)
            );

            // ──────────────────────────────────────────────────────────
            // STAGE 3: Merge, Deduplicate, and Interweave
            // ──────────────────────────────────────────────────────────
            // Combine the lists and de-duplicate by database Item ID.
            const combined = [...resumeItems, ...nextUpItems];

            const seen = new Set();
            const deduplicated = combined.filter((item) => {
                if (seen.has(item.Id)) return false;
                seen.add(item.Id);
                return true;
            });

            // ==========================================================
            // PLEX-STYLE CHRONOLOGICAL SORTING
            // ==========================================================
            //
            // Replicates Plex's signature dashboard logic by sorting the merged
            // array descending based on when the show/movie was last interacted with.
            // Instead of a rigid "all resume items first" block layout, this interweaves
            // your partially played movies/episodes with the next upcoming episodes in
            // the exact order they were last watched.
            //
            // Falls back to DateCreated (indexing date) or 0 (epoch) for safety.
            deduplicated.sort((a, b) => {
                // Retrieve or compute the most accurate activity timestamp available for item A.
                let timeA = 0;
                if (a._isResume && a.UserData?.LastPlayedDate) {
                    // If it's a resume item, we prioritize its direct, precise pause timestamp.
                    timeA = new Date(a.UserData.LastPlayedDate).getTime();
                } else if (a.SeriesId && seriesLastPlayedMap[a.SeriesId]) {
                    // If it's a next-up item, we prioritize its series' furthest-watched episode play date.
                    timeA = seriesLastPlayedMap[a.SeriesId];
                } else if (a.UserData?.LastPlayedDate) {
                    // Fallback to the item's own LastPlayedDate if available.
                    timeA = new Date(a.UserData.LastPlayedDate).getTime();
                } else {
                    // Fallback to the media creation/indexing timestamp.
                    timeA = new Date(a.DateCreated || 0).getTime();
                }

                // Retrieve or compute the most accurate activity timestamp available for item B.
                let timeB = 0;
                if (b._isResume && b.UserData?.LastPlayedDate) {
                    // If it's a resume item, we prioritize its direct, precise pause timestamp.
                    timeB = new Date(b.UserData.LastPlayedDate).getTime();
                } else if (b.SeriesId && seriesLastPlayedMap[b.SeriesId]) {
                    // If it's a next-up item, we prioritize its series' furthest-watched episode play date.
                    timeB = seriesLastPlayedMap[b.SeriesId];
                } else if (b.UserData?.LastPlayedDate) {
                    // Fallback to the item's own LastPlayedDate if available.
                    timeB = new Date(b.UserData.LastPlayedDate).getTime();
                } else {
                    // Fallback to the media creation/indexing timestamp.
                    timeB = new Date(b.DateCreated || 0).getTime();
                }

                // Sort descending: most recently active media at the start of the row.
                return timeB - timeA;
            });

            // Return deduplicated results trimmed to homeRowLimit
            const sliced = deduplicated.slice(0, homeRowLimit);
            return sliced.length > 0 ? sliced : null;
        }
    };
}

export function resumeRow(page, homeRowLimit) {
    return {
        id: 'resume',
        title: i18n.t('HeaderContinueWatching'),
        priority: 1,
        layout: 'landscape',
        cardType: 'resume',
        contextType: 'resume',
        fetchFn: async () => {
            // Consume the in-flight request fired by _fireRowPrefetch()
            // (parallel with Views) instead of issuing a new one.
            const preflight = page._consumePrefetch('resume');
            const res = await (preflight || api.getResumeItems({ Limit: homeRowLimit }));
            if (!res?.Items?.length) return null;

            // Defensively filter items using configured watched threshold
            const thresholdFraction = PlayerSettings.getWatchedThresholdFraction();
            const filtered = res.Items.filter((item) => {
                // Drop invalid items and container folders
                if (!item || item.IsFolder) return false;

                // Reconcile against recent authoritative playback stop state
                page._reconcileItemWithLastStopped(item);

                // Exclude items already marked as watched/played
                if (item.UserData?.Played) return false;

                // Exclude items that have reached or passed the watched threshold
                const positionTicks = item.UserData?.PlaybackPositionTicks || 0;
                const runTimeTicks = item.RunTimeTicks || 0;
                if (positionTicks > 0 && runTimeTicks > 0) {
                    const progress = positionTicks / runTimeTicks;
                    if (progress >= thresholdFraction) return false;
                }

                return true;
            });

            return filtered.length > 0 ? filtered : null;
        }
    };
}

export function nextUpRow(page, homeRowLimit) {
    return {
        id: 'next-up',
        title: i18n.t('NextUp'),
        priority: 1,
        layout: 'landscape',
        cardType: 'episode',
        contextType: 'nextUp',
        fetchFn: async () => {
            const maxDays = parseInt(storage.getItem('pref:nextUpMaxDays'), 10);
            const daysLimit = isNaN(maxDays) ? 365 : maxDays;

            const params = { Limit: homeRowLimit };
            if (daysLimit > 0) {
                const cutoff = new Date();
                cutoff.setDate(cutoff.getDate() - daysLimit);
                params.NextUpDateCutoff = cutoff.toISOString();
            }

            // Consume the in-flight request fired by _fireRowPrefetch()
            // (parallel with Views) instead of issuing a new one.
            const preflight = page._consumePrefetch('nextUp');
            const res = await (preflight || api.getNextUp(params));
            if (!res?.Items?.length) return null;

            const filtered = res.Items.filter((item) => {
                // Defensive guard: Drop non-playable container folders (e.g. Season/Series)
                if (!item || item.Type === 'Season' || item.Type === 'Series' || item.IsFolder) return false;

                // Reconcile against recent authoritative playback stop state
                page._reconcileItemWithLastStopped(item);

                // Drop items already watched or completed
                if (item.UserData?.Played) return false;

                const position = item.UserData?.PlaybackPositionTicks || 0;
                return position === 0;
            });

            return filtered.length > 0 ? filtered : null;
        }
    };
}
