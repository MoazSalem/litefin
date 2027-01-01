import { PlaybackState } from '../../shared/PlaybackState.js';
import '../../../styles/details.css';
import '../../../styles/season.css';
import { getActionTooltipsMode, bindActionTooltips } from '../shared/DetailsTooltips.js';
import Page from '../../Page.js';
import { bindMediaActions } from '../../../ui/MediaCardActions.js';
import { eventBus } from '../../../core/EventBus.js';
import { state } from '../../../core/StateManager.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';
import { composePage } from '../../shared/ComposePage.js';
import { disposeDetails } from './DetailsCleanup.js';
import { DetailsView } from './DetailsView.js';
import { DetailsEvents } from './DetailsEvents.js';
import { DetailsActions } from './DetailsActions.js';
import { DetailsRefresh } from './DetailsRefresh.js';
import { DetailsLoading } from './DetailsLoading.js';
import { TrackSelection } from './TrackSelection.js';
import { DetailsImages } from './DetailsImages.js';
import { SecondaryContent } from './SecondaryContent.js';
import { MusicRows } from './rows/MusicRows.js';
import { DetailsNavigation } from './DetailsNavigation.js';
import { CollectionRows } from './rows/CollectionRows.js';
import { DetailsVirtualRow } from './DetailsVirtualRow.js';
import { RichMetadata } from './RichMetadata.js';
import { TechnicalDetails } from './TechnicalDetails.js';
import { AnimeBadges } from './AnimeBadges.js';
import { DetailsHero } from './DetailsHero.js';
import { MetadataActions } from './MetadataActions.js';
import { ActionButtons } from './ActionButtons.js';
import { NextUpRow } from './rows/NextUpRow.js';
import { SeasonRows } from './rows/SeasonRows.js';
import { EpisodesRow } from './rows/EpisodesRow.js';
import { PeopleRows } from './rows/PeopleRows.js';
import { AdditionalParts } from './rows/AdditionalParts.js';
import { DetailsFocus } from './DetailsFocus.js';
import { MoreFromSeason } from './rows/MoreFromSeason.js';
import { Recommendations } from './rows/Recommendations.js';
import { DetailsPlayback } from './DetailsPlayback.js';
import { TrackMenus } from './TrackMenus.js';
import { TrackSelectionMenu } from './TrackSelectionMenu.js';
import { DisplayOrder } from './DisplayOrder.js';
import { AdjacentEpisodes } from './AdjacentEpisodes.js';
import { UserActions } from './UserActions.js';

const log = logger.create('DetailsPage');

class DetailsPage extends Page {
    constructor() {
        super();

        this._itemId = null;
        this._item = null;
        this._nextUp = null;
        this._seasons = null;
        this._episodes = null;
        this._seriesMarkers = null;
        this._people = null;

        this._similar = null;
        this._seerrRecommendations = null;

        // Reuse the exact backdrop URL for playback and trailers.
        this._backdropUrl = null;

        // Track/Version selection state
        this._selectedMediaSourceId = null;
        this._selectedAudioIndex = undefined;
        this._selectedSubtitleIndex = undefined;

        // Mark as async page for Navigation State
        this._isAsyncPage = true;

        // Adjacent episode navigation targets
        this._prevEpisode = null;
        this._nextEpisode = null;

        // Deferred loading flag: when set, the loading overlay stays visible
        // until focus restoration completes, preventing a visible "focus jump"
        // on back-navigation where the page content appears and then focus
        // snaps to a restored card.
        this._deferredLoading = false;
    }

    /**
     * Override _renderMediaCard to provide a default context for all
     * related content rows (Similar, Next Up, Cast).
     */
    _renderMediaCard(item, isLandscape, type, options = {}) {
        // Resolve contextType string cleanly so Page.js receives a valid string rather than an options Object
        const contextType = typeof options === 'string' ? options : options?.contextType || 'details-row';
        return super._renderMediaCard(item, isLandscape, type, contextType);
    }

    _getActionTooltipsMode() {
        return getActionTooltipsMode();
    }

    get _focusStateKey() {
        return `details:lastFocusedItem:${this._itemId}`;
    }

    async onInit() {
        bindMediaActions(this, {
            groups: () => [
                ...Object.values(this._virtualRows || {}).map((row) => row.items),
                this._episodes,
                this._nextUp,
                this._playlistGrid?.items,
                this._songsGrid?.items,
                this._episodeGrid?.items
            ],
            remember: (card, sectionId) =>
                state.set(this._focusStateKey, {
                    itemId: card.dataset.itemId,
                    sectionId
                }),
            options: {
                reconcile: (item) => this._reconcileItemWithLastStopped(item)
            }
        });

        this._itemId = this.params.id;

        try {
            // Setup focus
            this._setupFocus();

            // Bind actions
            this._bindActions();

            // Setup action button tooltip listener
            this._setupTooltipListener();

            this._subscribeToUpdates();

            // Translate static UI labels
            i18n.translateDOM(this.el);

            // Load item details
            await this._loadDetails();
            if (this._isDestroyed) return;

            // Mark the page as rendered, fulfilling the Promise for NavigationState
            // to restore scroll/focus natively
            this.markReady();

            // Notify App once the post-render frame settles so deferred player
            // chunk prewarming waits until all secondary rows have mounted.
            if (this._isMounted) {
                requestAnimationFrame(() => {
                    if (this._isMounted) {
                        eventBus.emit('details:ready', { itemId: this._itemId });
                    }
                });
            }

            // Returning from a local trailer may queue a remote trailer for this item.
            const pendingChain = state.get('details:autoChainRemote');
            if (pendingChain && pendingChain === this._itemId) {
                // Consume the flag immediately so it won't re-fire on next visit
                state.delete('details:autoChainRemote');
                log.info(
                    '[AutoChain] Detected pending remote chain for item',
                    this._itemId,
                    '— opening remote trailer'
                );

                // Short delay: let the page settle visually before slamming the
                // overlay on top. Prevents a jarring instant transition.
                this._trailerTimer = setTimeout(() => this._playback().showRemoteTrailer(), 300);
            }
        } catch (err) {
            log.error('onInit failed', err);
        }
    }

    /**
     * Listen for focus changes and update the action button tooltip label.
     * Positions the tooltip centered directly underneath the currently focused button.
     */
    _setupTooltipListener() {
        bindActionTooltips(this, {
            pressAndHold: true,
            initialTarget: () =>
                document.activeElement && document.activeElement.closest('#actions')
                    ? document.activeElement
                    : this.$('.resume-btn:not(.hidden)') || this.$('.play-btn')
        });
    }

    onBack() {
        // 1. Track Menu (Higher priority if overlay)
        if (this._isTrackMenuOpen) {
            this._closeTrackMenu();
            return true;
        }

        // 2. Rich Meta Trap
        if (this._isRichMetaActive) {
            log.debug('RichMeta: Back pressed, exiting trap');
            this._deactivateRichMeta();
            return true;
        }
        return super.onBack();
    }

    destroy() {
        disposeDetails(this);
        super.destroy();
    }
}

composePage(
    DetailsPage,
    DetailsView,
    DetailsEvents,
    DetailsActions,
    DetailsRefresh,
    PlaybackState,
    DetailsLoading,
    TrackSelection,
    DetailsImages,
    SecondaryContent,
    MusicRows,
    DetailsNavigation,
    CollectionRows,
    DetailsVirtualRow,
    RichMetadata,
    TechnicalDetails,
    AnimeBadges,
    DetailsHero,
    MetadataActions,
    ActionButtons,
    NextUpRow,
    SeasonRows,
    EpisodesRow,
    PeopleRows,
    AdditionalParts,
    DetailsFocus,
    MoreFromSeason,
    Recommendations,
    DetailsPlayback,
    TrackMenus,
    TrackSelectionMenu,
    DisplayOrder,
    AdjacentEpisodes,
    UserActions
);

export default DetailsPage;
