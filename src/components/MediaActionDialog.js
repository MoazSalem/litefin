/**
 * ============================================================================
 * Shared item menu. Home adds primary actions to the same list Details uses.
 * ============================================================================
 */
import Component from '../core/Component.js';
import { api } from '../api/index.js';
import { seerr } from '../api/seerrClient.js';
import { router } from '../core/Router.js';
import { state } from '../core/StateManager.js';
import { eventBus } from '../core/EventBus.js';
import { getRemovalTargets } from '../core/TargetMembership.js';
import MediaPlayback, { isGame } from '../core/MediaPlayback.js';
import {
    findCatalogMatch,
    canPlayGhost,
    canShuffle,
    seerrTarget,
    selectedSource,
    selectVersion,
    setPlayed
} from '../core/MediaActions.js';
import { focusManager } from '../ui/FocusManager.js';
import { toast } from '../ui/Toast.js';
import { logger } from '../utils/Logger.js';
import { i18n } from '../utils/i18n.js';
import { escapeHtml } from '../utils/Utils.js';
import { setFavorite } from './FavoriteButton.js';
import MediaInfoModal from './MediaInfoModal.js';
import { IdentifyModal } from './IdentifyModal.js';
import { ImageEditorModal } from './ImageEditorModal.js';
import SubtitleEditorModal from './SubtitleEditorModal.js';
import AddToTargetModal from './AddToTargetModal.js';
import '../styles/media-actions.css';

const log = logger.create('MediaActionDialog');

const removalActions = {
    'remove-from-playlist': { kind: 'playlist', title: 'RemoveFromPlaylist' },
    'remove-from-collection': { kind: 'collection', title: 'RemoveFromCollection' }
};

function timestamp(ticks) {
    const seconds = Math.floor(ticks / 10000000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const pad = (value) => ('0' + value).slice(-2);
    return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(seconds % 60);
}

export default class MediaActionDialog extends Component {
    /**
     * @param {Object} page Active page owning Back and child focus sections.
     * @param {Object} item Home row summary or the full Details item.
     * @param {Object} options Host callbacks for edits, data changes and navigation.
     * Set details to true to omit actions already shown on the page.
     */
    constructor(page, item, options = {}) {
        super();
        this._page = page;
        this._item = options.details ? item : { ...item };
        this._itemId = item.Id;
        this._options = options;
        this._currentUser = options.user || state.get('user:data');
        this._loaded = !!options.details;
        if (item._tmdbId && item._mediaType) {
            this._catalogItem = item;
            this._seerr = { mediaType: item._mediaType, tmdbId: item._tmdbId };
        }
    }

    // Existing editors temporarily take over the active page's Back handler.
    get onBack() {
        return this._page.onBack;
    }

    set onBack(handler) {
        this._page.onBack = handler;
    }

    registerFocusSection(...args) {
        return this._page.registerFocusSection(...args);
    }

    _restoreSavedTrackSelections() {
        this._page._restoreSavedTrackSelections?.();
    }

    _refreshItem() {
        this._options.onRefresh?.(this._itemId);
    }

    _playback() {
        return new MediaPlayback(this, this._item, {
            mediaSourceId: selectedSource(this._item),
            fromBrowse: true
        });
    }

    _primaryActions() {
        const item = this._item;
        const data = item.UserData || {};
        const options = [];
        const add = (id, key) => options.push({ id, label: i18n.t(key) });
        const game = isGame(item);
        const playable = item.PlayAccess !== 'None' && !['Virtual', 'Offline'].includes(item.LocationType);
        const progress = !game && data.PlaybackPositionTicks > 0;
        if (playable) {
            if (progress) {
                options.push({
                    id: 'resume',
                    label: i18n.t('ResumeAt', [timestamp(data.PlaybackPositionTicks)])
                });
            }
            add('play', game ? 'PlayGame' : progress ? 'PlayFromBeginning' : 'Play');
            if (!game && canPlayGhost(item)) add('ghost', 'GhostMode');
            if (!game && canShuffle(item)) add('shuffle', 'Shuffle');
        }
        const { local, remote } = new MediaPlayback(this, item).trailers;
        if (!game && (local || remote)) add('trailer', 'WatchTrailer');
        if (!game && (this._loaded || item.UserData) && !['TvChannel', 'Program'].includes(item.Type)) {
            add('watched', data.Played ? 'MarkUnwatched' : 'MarkWatched');
        }
        if (this._loaded || item.UserData) add('favorite', data.IsFavorite ? 'RemoveFromFavorites' : 'AddToFavorites');
        if (progress) add('reset', 'ResetProgress');
        add('details', this._catalogItem ? 'SeerrViewInJellyfin' : 'ViewDetails');
        if (item.Type === 'Episode' && item.SeasonId) add('go-to-season', 'GoToSeason');
        return options;
    }

    _actions() {
        const options = [];
        if (this._catalogItem) {
            options.push({ id: 'seerr-details', label: i18n.t('SeerrDetails') });
            if (typeof this._watchlisted === 'boolean') {
                options.push({
                    id: 'watchlist',
                    label: i18n.t(this._watchlisted ? 'SeerrRemoveFromWatchlist' : 'SeerrAddToWatchlist')
                });
            }
            if (!this._loaded) return options;
        }
        if (!this._options.details) options.push(...this._primaryActions());
        const item = this._item;
        if (['Episode', 'Season'].includes(item.Type) && item.SeriesId) {
            options.push({ id: 'go-to-series', label: i18n.t('GoToSeries') });
        } else if (item.Type === 'Audio' && item.AlbumId) {
            options.push({ id: 'go-to-album', label: i18n.t('GoToAlbum') });
        }
        if (this._seerr && !this._catalogItem) options.push({ id: 'seerr-details', label: i18n.t('SeerrDetails') });
        // Wait for item-specific permissions and media sources, never infer
        // destructive permissions from a cached Home card.
        if (!this._loaded) return options;
        if (this._item?.MediaSources?.length > 1) {
            options.push({ id: 'select-version', label: i18n.t('SelectVersion') });
        }

        if (this._options.onOrder && this._item?.Type === 'BoxSet') {
            options.push({ id: 'display-order', label: i18n.t('LabelDisplayOrder') || 'Display order' });
        }

        if (this._item?.MediaSources?.length > 0) {
            options.push({ id: 'media-info', label: i18n.t('MoreMediaInfo') || 'Media Info' });
        }

        // ── Subtitle Editing Permission Check ────────────────────────────────
        // Based on jellyfin-web canEditSubtitles logic
        if (this._item && this._currentUser) {
            const i = this._item;
            const p = this._currentUser.Policy || {};
            const isOffline = i.LocationType === 'Offline';
            const isVirtual = i.LocationType === 'Virtual';
            const invalidSubtitleTypes = ['TvChannel', 'Program', 'Timer', 'SeriesTimer', 'UserRootFolder', 'UserView'];

            if (i.MediaType === 'Video' && !isOffline && !isVirtual && !invalidSubtitleTypes.includes(i.Type)) {
                if (p.EnableSubtitleManagement || p.IsAdministrator) {
                    options.push({ id: 'edit-subtitles', label: i18n.t('EditSubtitles') || 'Edit Subtitles' });
                }
            }
        }

        if (this._manageActions().length) {
            options.push({ id: 'manage', label: i18n.t('Manage') });
        }
        return options;
    }

    _manageActions() {
        const options = [];
        // ── Admin Permissions Check (Refresh, Identify, Edit Images) ─────────
        // Following jellyfin-web logic: only administrators can manage metadata & images
        if (this._currentUser?.Policy?.IsAdministrator) {
            const i = this._item;
            const invalidRefreshTypes = ['Timer', 'SeriesTimer', 'Program', 'TvChannel'];
            const isLiveTv = i.CollectionType === 'livetv';
            const isIncompleteRecording = i.Type === 'Recording' && i.Status !== 'Completed';

            if (!invalidRefreshTypes.includes(i.Type) && !isLiveTv && !isIncompleteRecording) {
                options.push({ id: 'refresh', label: i18n.t('RefreshMetadata') || 'Refresh metadata' });

                // Identify Remote Metadata (supported on Movies, Series, BoxSets, MusicAlbums, Persons, etc.)
                const invalidIdentifyTypes = [
                    'Folder',
                    'UserRootFolder',
                    'CollectionFolder',
                    'UserView',
                    'TvChannel',
                    'Program',
                    'Timer',
                    'SeriesTimer'
                ];
                if (!invalidIdentifyTypes.includes(i.Type)) {
                    options.push({ id: 'identify', label: i18n.t('Identify') || 'Identify' });
                }

                // Edit Images (supported on all standard media items)
                options.push({ id: 'edit-images', label: i18n.t('EditImages') || 'Edit Images' });
            }
        }

        if (this._item && this._currentUser) {
            if (this._supportsMembershipActions()) {
                const policy = this._currentUser.Policy;
                // User playlist creation/addition
                options.push({ id: 'add-to-playlist', label: i18n.t('AddToPlaylist') });
                if (this._manageLookup?.targets.playlist?.length) {
                    options.push({ id: 'remove-from-playlist', label: i18n.t('RemoveFromPlaylist') });
                }

                // Server collection creation/addition (Admin privilege required)
                if (policy?.IsAdministrator) {
                    options.push({ id: 'add-to-collection', label: i18n.t('AddToCollection') || 'Add to Collection' });
                }
                if (this._manageLookup?.targets.collection?.length) {
                    options.push({ id: 'remove-from-collection', label: i18n.t('RemoveFromCollection') });
                }
            }

            // ── Delete Media Permission Check ────────────────────────────────────
            // Only show delete option if the item explicitly reports CanDelete=true
            if (this._item.CanDelete === true && this._options.onDelete) {
                options.push({ id: 'delete', label: i18n.t('DeleteMedia') || 'Delete media' });
            }
        }
        return options;
    }

    _supportsMembershipActions() {
        const excludedTypes = ['Person', 'CollectionFolder', 'UserView', 'Folder', 'Genre', 'Studio', 'Year'];
        return this._currentUser && this._item?.Id && !excludedTypes.includes(this._item.Type);
    }

    render() {
        return `<div class="modal-overlay visible media-actions" id="details-more-menu">
            <div class="settings-modal" role="dialog" aria-modal="true" aria-labelledby="media-actions-title">
                <div class="modal-header">
                    <h2 id="media-actions-title"></h2>
                    <div class="media-action-subtitle" aria-live="polite"></div>
                    <div class="media-action-progress" hidden><div></div></div>
                </div>
                <div class="modal-options"></div>
                <div class="modal-actions">
                    <button class="modal-action-btn" data-id="cancel" tabindex="0">${i18n.t('ButtonCancel')}</button>
                </div>
            </div>
        </div>`;
    }

    onMounted() {
        this._oldOnBack = this.onBack;
        this.onBack = () => {
            this._back();
            return true;
        };
        this.el.onclick = (e) => {
            e.stopPropagation();
            if (e.target === this.el) return this._back();
            const button = e.target.closest('button[data-id]');
            if (button) this._choose(button.dataset.id);
        };
        this._list();
        focusManager.pushTrap(this.el, {
            orientation: 'vertical',
            defaultFocusSelector: this._editorId ? `[data-id="${this._editorId}"]` : null
        });
        if (this._mode === 'manage') this._openManage();
        if (this._catalogItem) {
            seerr
                .isWatchlisted(this._seerr.mediaType, this._seerr.tmdbId)
                .then((value) => {
                    this._watchlisted = value;
                    if (this.el && !this._mode) this._list();
                })
                .catch((err) => log.warn('Watchlist status unavailable', err));
        }
        this._load().catch((err) => log.warn('Could not load additional actions', err));
    }

    async _load() {
        if (!this._loaded) {
            try {
                const target = this._catalogItem ? await findCatalogMatch(this._seerr) : this._item;
                if (!this.el || !target?.Id) return;
                const full = await api.getItem(target.Id, {
                    Fields: 'SeriesId,MediaSources,MediaStreams,CanDelete,ProviderIds,SeriesTmdbId,Tags,RemoteTrailers,RunTimeTicks'
                });
                if (!this.el || !full || full.Id !== target.Id) return;
                if (this._busy) return;
                this._itemId = full.Id;
                this._item = { ...target, ...full, CanDelete: full.CanDelete === true };
                this._options.reconcile?.(this._item);
                this._loaded = true;
                this._list();
            } catch (err) {
                log.warn('Using available row actions', err);
            }
        }
        if (!this._currentUser) {
            this._currentUser = await api.getCurrentUser();
            if (!this.el) return;
            this._list();
        }
        if (!this.el || this._seerr) return;
        if ((await seerr.isAvailable()) && this.el) {
            this._seerr = await seerrTarget(this._item);
            if (this._seerr && this.el && !this._mode) this._list();
        }
    }

    _list(mode = this._mode, focusId) {
        const item = this._item;
        const current = focusManager.getFocused();
        const restore = this.el.contains(current);
        const sameList = mode === this._mode;
        this._mode = mode;
        let title = this._options.details ? i18n.t('MoreOptions') : item.SeriesName || item.Name;
        let subtitle = '';
        if (!this._options.details) {
            if (item.Type === 'Episode' && item.IndexNumber != null) {
                const season = item.ParentIndexNumber;
                const episode = `E${String(item.IndexNumber).padStart(2, '0')}`;
                const episodeNumber = season == null ? episode : `S${String(season).padStart(2, '0')} ${episode}`;
                subtitle = item.SeriesName ? `${episodeNumber} - ${item.Name}` : episodeNumber;
            } else {
                subtitle = item.SeriesName ? item.Name : item.ProductionYear;
            }
        }
        let options;
        if (mode === 'manage') {
            title = i18n.t('Manage');
            options = this._manageActions();
            if (this._manageLookup?.pending) subtitle = i18n.t('LoadingRemovalTargets');
            else if (this._manageLookup?.failed) subtitle = i18n.t('ErrorLoadingRemovalTargets');
        } else if (this._removal && removalActions[mode]) {
            const { kind, target } = this._removal;
            title = i18n.t(removalActions[mode].title);
            if (target) {
                subtitle = target.Name;
                const count = target.entryIds?.length;
                options = [
                    {
                        id: 'confirm-removal',
                        label: count > 1 ? i18n.t('RemoveAllPlaylistEntries', [count]) : i18n.t('ButtonRemove')
                    }
                ];
            } else {
                subtitle = '';
                options = this._manageLookup.targets[kind].map((candidate, index) => ({
                    id: 'removal-target-' + index,
                    label: candidate.Name,
                    target: candidate
                }));
            }
        } else if (mode === 'delete') {
            title = i18n.t('DeleteMediaConfirmTitle');
            subtitle = item.Name + ' — ' + i18n.t('DeleteMediaConfirmMessage');
            options = [{ id: 'confirm-delete', label: i18n.t('Delete') }];
        } else if (mode === 'refresh') {
            title = i18n.t('RefreshMetadata');
            options = [
                { id: 'scan', label: i18n.t('ScanForNewAndUpdatedFiles'), mode: 'Default', replace: false },
                { id: 'missing', label: i18n.t('SearchForMissingMetadata'), mode: 'FullRefresh', replace: false },
                { id: 'all', label: i18n.t('ReplaceAllMetadata'), mode: 'FullRefresh', replace: true }
            ];
        } else if (mode === 'select-version') {
            title = i18n.t('SelectVersion');
            const selected = selectedSource(item) || item.MediaSources[0].Id;
            options = item.MediaSources.map((source, i) => ({
                id: 'version-' + i,
                label: source.Name || i18n.t('AppVersion', [i + 1]),
                sourceId: source.Id,
                selected: selected === source.Id
            }));
        } else {
            options = this._actions();
        }
        this._visible = options;
        this.$('h2').textContent = title;
        this.$('.media-action-subtitle').textContent = subtitle || '';
        const progress = this.$('.media-action-progress');
        const ticks = item.UserData?.PlaybackPositionTicks;
        progress.hidden = !!mode || this._options.details || !(ticks > 0 && item.RunTimeTicks > 0);
        if (!progress.hidden)
            progress.firstElementChild.style.width = Math.min(100, (100 * ticks) / item.RunTimeTicks) + '%';
        const container = this.$('.modal-options');
        const previous = sameList && current?.dataset?.id;
        container.innerHTML = options
            .map(({ id, label, selected }) => {
                const danger = id === 'delete' || id === 'confirm-delete' || id === 'confirm-removal';
                return `<button class="modal-option-btn${danger ? ' danger-action' : ''}" data-id="${id}" tabindex="0">
                <span>${selected ? '✓ ' : ''}${escapeHtml(label)}</span>
            </button>`;
            })
            .join('');
        if (!options.length) container.textContent = i18n.t('NoOptionsAvailable');
        if (restore) {
            focusManager.invalidateCache('__trap__');
            const target =
                focusId || previous || (mode === 'delete' ? 'cancel' : options.find((opt) => opt.selected)?.id);
            focusManager.focusElement(this.$('[data-id="' + target + '"]') || this.$('button'));
        }
    }

    _back() {
        if (this._busy) return;
        if (this._removal?.target) {
            this._removal.target = null;
            this._list(this._mode, this._removal.focusId);
        } else if (this._removal) {
            this._removal = null;
            this._list('manage', this._mode);
        } else if (this._mode === 'refresh' || this._mode === 'delete') this._list('manage', this._mode);
        else if (this._mode) {
            this._manageLookup = null;
            this._list(null, this._mode);
        } else this.destroy();
    }

    onBeforeDestroy() {
        if (!this.el) return;
        this._removal = null;
        this._manageLookup = null;
        this.onBack = this._oldOnBack;
        focusManager.popTrap();
        if (this._modified) {
            this._modified = false;
            this._refreshItem();
        }
    }

    async _openManage() {
        const kinds = [];
        if (this._supportsMembershipActions()) {
            const policy = this._currentUser.Policy;
            kinds.push('playlist');
            if (policy?.IsAdministrator || policy?.EnableCollectionManagement) kinds.push('collection');
        }
        const lookup = { targets: {}, pending: kinds.length };
        this._manageLookup = lookup;
        this._list('manage');

        const isActive = () => this.el && this._manageLookup === lookup;
        await Promise.all(
            kinds.map(async (kind) => {
                try {
                    lookup.targets[kind] = await getRemovalTargets(this._itemId, kind, isActive);
                } catch (err) {
                    if (!isActive()) return;
                    log.warn('Could not load removal targets', kind, err);
                    lookup.failed = true;
                }
                lookup.pending--;
                if (isActive() && this._mode === 'manage') this._list();
            })
        );
    }

    // Child editors call this when Back returns to their launching menu.
    _showMoreOptionsModal(itemId, transitionContext = null) {
        if (this.el || !this._page._isMounted) return;
        const origin = transitionContext?.prevFocus || this._origin;
        if (origin && document.contains(origin)) focusManager.focusElement(origin);
        this.mount(document.body);
        this._modified = this._modified || transitionContext?.hasModified;
    }

    _openEditor(id) {
        const itemId = this._itemId;
        const context = {
            prevFocus: focusManager.getFocused(),
            prevSection: focusManager.getActiveSection(),
            oldOnBack: this.onBack,
            fromMoreOptions: true
        };
        this._editorId = id;
        this._origin = context.prevFocus;
        switch (id) {
            case 'identify':
                return IdentifyModal.show(itemId, this, context);
            case 'edit-images':
                return ImageEditorModal.show(itemId, this, context);
            case 'edit-subtitles':
                return SubtitleEditorModal.show(itemId, this, context);
            case 'media-info':
                return MediaInfoModal.show(itemId, this, context);
            case 'add-to-playlist':
                return AddToTargetModal.show(this, itemId, 'playlist', context);
            case 'add-to-collection':
                if (this._currentUser?.Policy?.IsAdministrator)
                    return AddToTargetModal.show(this, itemId, 'collection', context);
        }
    }

    async _choose(id) {
        if (this._busy) return;
        if (id === 'cancel') return this._back();
        const action = this._visible.find((option) => option.id === id);
        if (!action) return;
        if (id === 'manage') return this._openManage();
        if (removalActions[id]) {
            this._removal = { kind: removalActions[id].kind };
            this._list(id, 'removal-target-0');
            return;
        }
        if (action.target) {
            this._removal.target = action.target;
            this._removal.focusId = id;
            this._list(this._mode, 'cancel');
            return;
        }
        if (['delete', 'refresh', 'select-version'].includes(id)) {
            this._list(id);
            return;
        }
        const item = this._item;
        const data = item.UserData || {};
        const removal = this._removal;
        this._busy = true;
        try {
            if (this._mode === 'select-version') {
                if (!action.selected) {
                    selectVersion(item.Id, action.sourceId);
                    this._options.onVersion?.(action.sourceId);
                }
                this._list(null, 'select-version');
                return;
            }
            if (this._mode === 'refresh') {
                await this._scan(action);
            } else if (id === 'confirm-delete') {
                if (item.CanDelete !== true) return;
                await api.delete(`/Items/${item.Id}`);
                api.clearEtagCache();
                state.delete('home:pageCache');
                toast.show(i18n.t('Success'));
            } else if (id === 'confirm-removal') {
                const { kind, target } = removal;
                if (kind === 'playlist') await api.removeFromPlaylist(target.Id, target.entryIds);
                else await api.removeFromCollection(target.Id, item.Id);
                api.clearEtagCache();
                state.delete('home:pageCache');
                if (kind === 'collection') state.delete(`details:collections:${item.Id}`);
                toast.show(i18n.t(kind === 'collection' ? 'ItemRemovedFromCollection' : 'ItemRemovedFromPlaylist'));
            } else if (id === 'watchlist') {
                await seerr.setWatchlisted(this._catalogItem, !this._watchlisted);
                toast.show(i18n.t(this._watchlisted ? 'SeerrRemovedFromWatchlist' : 'SeerrAddedToWatchlist'));
            } else if (id === 'favorite') {
                await setFavorite(item.Id, !data.IsFavorite);
                item.UserData = { ...data, IsFavorite: !data.IsFavorite };
            } else if (id === 'watched' || id === 'reset') {
                await setPlayed(item, id === 'watched' && !data.Played);
            }
            if (!this.el) return;
            if (
                [
                    'play',
                    'resume',
                    'ghost',
                    'shuffle',
                    'trailer',
                    'details',
                    'go-to-series',
                    'go-to-season',
                    'go-to-album',
                    'seerr-details'
                ].includes(id)
            )
                this._options.onNavigate?.();
            this.destroy();
            switch (id) {
                case 'play':
                case 'resume':
                case 'ghost':
                case 'shuffle':
                    return await this._playback().play({
                        resume: id === 'resume',
                        ghostMode: id === 'ghost',
                        isShufflePlay: id === 'shuffle'
                    });
                case 'trailer':
                    return this._playback().playTrailer();
                case 'details':
                    return router.navigate(`/details/${item.Id}`);
                case 'go-to-series':
                    return router.navigate(`/details/${item.SeriesId}`);
                case 'go-to-season':
                    return router.navigate(`/details/${item.SeasonId}`);
                case 'go-to-album':
                    return router.navigate(`/details/${item.AlbumId}`);
                case 'seerr-details':
                    return router.navigate(`/seerr/${this._seerr.mediaType}/${this._seerr.tmdbId}`);
                case 'display-order':
                    return this._options.onOrder();
                case 'watchlist':
                    return this._options.onWatchlist?.();
                case 'confirm-delete':
                    return this._options.onDelete(item.Id);
                case 'confirm-removal':
                    return (this._options.onMembershipRemoved || this._options.onRefresh)?.(item.Id, removal.kind);
                case 'watched':
                case 'reset':
                case 'favorite':
                    return await this._options.onUserData?.(item, id);
                default:
                    if (this._mode === 'refresh') return this._options.onScan?.(item.Id);
                    return await this._openEditor(id);
            }
        } catch (err) {
            log.error('Failed media action', id, err);
            if (id === 'confirm-removal' && removal.kind === 'collection' && err.status === 403) {
                toast.show(i18n.t('CollectionRemovalPermissionDenied'));
            } else {
                toast.show(i18n.t(this._mode === 'refresh' ? 'MessageRefreshFailed' : 'LabelFailed'));
            }
        } finally {
            this._busy = false;
        }
    }

    async _scan(action) {
        await api.refreshItem(this._itemId, {
            MetadataRefreshMode: action.mode,
            ImageRefreshMode: action.mode,
            ReplaceAllMetadata: action.replace,
            ReplaceAllImages: action.replace
        });
        api.clearEtagCache();
        state.clearByPrefix('home:');
        state.clearByPrefix('details:');
        eventBus.emit('item:metadataChanged', {
            itemId: this._itemId,
            scope: 'item',
            seriesId: this._item.SeriesId,
            seasonId: this._item.SeasonId
        });
        toast.show(i18n.t('MessageRefreshQueued'));
    }
}
