import { detailsFields, fetchDetails } from './DetailsData.js';
import { api } from '../../../api/index.js';
import { selectedSource } from '../../../core/MediaActions.js';
import { state } from '../../../core/StateManager.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';
import { storage } from '../../../utils/StorageService.js';

const log = logger.create('DetailsPage');

export const DetailsLoading = {
    async _loadDetails() {
        // Invalidate optional metadata before starting a different item load.
        this._watchProvidersRequestId = (this._watchProvidersRequestId || 0) + 1;
        const providersContainer = this.$('#watch-providers-container');
        if (providersContainer) providersContainer.classList.add('hidden');
        this.setLoading(true);
        this._hasEnteredEpisodesGrid = false;
        this._seriesMarkers = null;

        try {
            // ────────────────────────────────────────────────────────────────────────
            // 1. Fetch Base Item Details (blocking — page needs this to render)
            // ────────────────────────────────────────────────────────────────────────
            // Build requested fields for base details fetch
            // Default to 'genres-studios-writers' to avoid hundreds of tag chips on initial load
            const fields = detailsFields(true);

            const userPromise = state.get('user:data') ? Promise.resolve(state.get('user:data')) : api.getCurrentUser();

            const item = await fetchDetails(this._itemId, fields);
            if (this._isDestroyed) {
                await userPromise;
                return;
            }
            this._item = item;

            // Reconcile with authoritative client state if server database commit is still in flight
            this._reconcileItemWithLastStopped(this._item);

            // Synchronize container layout class once item type is determined
            this._updateLayoutClasses();

            // Cache Series item for reuse across child Season/Episode detail pages
            if (item.Type === 'Series') {
                state.set(`details:series:${item.Id}`, item);
            }

            // Restore persisted version selection before the hero renders, so its
            // technical details describe the version Play will use
            this._selectedMediaSourceId = selectedSource(item);

            // Render all text content immediately — only needs this._item
            this._renderHeroText();
            this._setupFavoriteButton();
            this._renderRichMetadata();
            void this._loadWatchProviders();
            this._updateTrailerButton();

            // Load adjacent episode navigation buttons if the active media item is an Episode
            if (item.Type === 'Episode') {
                this._loadAdjacentEpisodes();
            } else {
                this._updateAdjacentEpisodeButtons();
            }

            // =========================================================================
            // Restore Persisted Track Selections for this Media Item
            // =========================================================================
            // When resuming or navigating to an item where the user previously selected
            // an audio commentary or subtitle track, restore that selection using
            // identity-aware reconciliation so that any stream index shifts (e.g. from
            // newly downloaded external subtitles) automatically re-map to the right stream.
            // =========================================================================
            const activeSource =
                this._item.MediaSources?.find((m) => m.Id === this._selectedMediaSourceId) ||
                this._item.MediaSources?.[0];

            this._restoreSavedTrackSelections(activeSource);

            // Await user data (likely already resolved from state cache)
            this._currentUser = await userPromise;
            if (this._isDestroyed) return;

            // ────────────────────────────────────────────────────────────────────────
            // 2. Fire background images (non-blocking)
            // ────────────────────────────────────────────────────────────────────────
            this._loadImages();

            // ────────────────────────────────────────────────────────────────────────
            // 3. Load logo — await for backdrop layouts (where logo is the primary
            //    title), fire-and-forget for poster layouts (text title is sufficient)
            // ────────────────────────────────────────────────────────────────────────
            const detailsLayout = this._getDetailsLayout(this._item);
            const isBackdropLayout = detailsLayout === 'backdropMinimal' || detailsLayout === 'backdropLeft';
            if (isBackdropLayout) {
                await this._loadLogoAsync();
                if (this._isDestroyed) return;
            } else {
                this._loadLogo();
            }

            // ────────────────────────────────────────────────────────────────────────
            // 4. Hide loading — main text content is visible, images/logo loading in bg
            //    But if we have a pending focus target to restore (back-navigation),
            //    defer hiding the overlay until focus lands on the target row.
            //    This prevents a visible "focus jump" where the page content appears
            //    and then focus snaps to a restored card a frame later.
            // ────────────────────────────────────────────────────────────────────────
            const focusStateKey = `details:lastFocusedItem:${this._itemId}`;
            const hasFocusTarget = this._pendingNavState || state.get(focusStateKey);
            if (hasFocusTarget) {
                this._deferredLoading = true;
            } else {
                this.setLoading(false);

                // No restore target, so the page is about to become interactive right
                // now — before secondary content (cast, similar, collections) below has
                // even started loading. Force focus onto Resume immediately rather than
                // waiting for the deferred block further down, which only runs once all
                // of that secondary content finishes. Only do this if no modal is active.
                const modalOpen = document.querySelector('.modal-overlay.visible');
                if (!modalOpen) {
                    this._resumeFocusForced = this._focusResumeButton();
                }
            }

            // ────────────────────────────────────────────────────────────────────────
            // 5. Load secondary content in visual order (top rows first, bottom rows last)
            // ────────────────────────────────────────────────────────────────────────
            // 5a. Primary rows first (seasons, episodes, cast, special features)
            await this._loadSecondaryContent();
            if (this._isDestroyed) return;

            // 4b. Bottom-of-page rows after (similar items, collections, seerr recommendations)
            if (this._item.Type !== 'Season') {
                await this._loadSimilar();
                if (this._isDestroyed) return;
            }
            if (this._item.Type === 'Movie' || this._item.Type === 'Series') {
                await this._loadItemCollections();
                if (this._isDestroyed) return;
            }
            // Fetch and display Seerr recommendations row for movies, series, seasons, and episodes
            await this._loadSeerrRecommendations();
            if (this._isDestroyed) return;

            // Trigger theme song background audio if user has activated it
            if (storage.getItem('pref:playThemeSongs') === 'true') {
                void this._playThemeSong();
            }

            // ────────────────────────────────────────────────────────────────────────
            // 5. Post-render tasks (navigation chain, focus restoration)
            // ────────────────────────────────────────────────────────────────────────
            await new Promise((resolve) => {
                requestAnimationFrame(() => {
                    if (!this._isDestroyed) this._rebuildNavigationChain();
                    resolve();
                });
            });

            if (this._isDestroyed) return;
            focusManager.invalidateCache('details-actions');

            requestAnimationFrame(() => {
                if (this._isDestroyed) return;
                const stateKey = `details:lastFocusedItem:${this._itemId}`;
                let lastFocusedObj = null;

                if (storage.getItem('pref:disableFocusRestore') !== 'true') {
                    lastFocusedObj = state.get(stateKey);
                } else {
                    state.delete(stateKey);
                }

                let restoredFocus = false;

                if (lastFocusedObj) {
                    const targetId = lastFocusedObj.itemId;
                    const sectionId = lastFocusedObj.sectionId;

                    const virtualRow = this._virtualRows ? this._virtualRows[sectionId] : null;

                    if (virtualRow) {
                        this.setActiveSection(sectionId, false);
                        const node = virtualRow.ensureItemRendered(targetId);
                        if (node) {
                            focusManager.focusElement(node, { instantScroll: true });
                            restoredFocus = true;
                        }
                    } else {
                        const sectionConfig = focusManager.getSectionConfig(sectionId);
                        const sectionContainer = sectionConfig ? sectionConfig.container : this.el;
                        const savedCard = sectionContainer.querySelector(
                            `[data-item-id="${targetId}"], [data-id="${targetId}"]`
                        );
                        if (savedCard) {
                            this.setActiveSection(sectionId, false);
                            focusManager.focusElement(savedCard, { instantScroll: true });
                            restoredFocus = true;
                        }
                    }

                    state.delete(stateKey);
                }

                if (!restoredFocus) {
                    if (this._pendingNavState) {
                        // A Back-navigation left us a section/index to restore (e.g.
                        // returning from Settings via the sidebar). Consume it now —
                        // otherwise it just sits here forever, since DetailsPage never
                        // triggers the base-class restore itself, and the Resume-button
                        // fallback below would be skipped without ever taking its place.
                        this.restoreScrollFocusWhenReady();
                    } else if (!this._resumeFocusForced) {
                        this._focusResumeButton();
                    }
                }

                // If loading was deferred for focus restoration, reveal the page now
                // that focus has been placed (or attempted). This prevents the visible
                // "focus jump" when the page content is revealed and focus snaps to a
                // restored card in a later frame.
                if (this._deferredLoading) {
                    this._deferredLoading = false;
                    this.setLoading(false);
                }
            });
        } catch (error) {
            if (this._isDestroyed) return;
            log.error('Failed to load', error);
            this.showError(i18n.t('FailedToLoadDetails'));
            this.setLoading(false);
        }
    }
};
