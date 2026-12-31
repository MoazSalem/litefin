import { getActionTooltipsMode, bindActionTooltips, disposeActionTooltips } from '../shared/DetailsTooltips.js';
import { renderPersonShell } from '../person/PersonShell.js';
import { bindPersonSwitcher } from '../person/PersonSwitcher.js';
import Page from '../../Page.js';
import { bindMediaActions } from '../../../ui/MediaCardActions.js';
import { router } from '../../../core/Router.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { logger } from '../../../utils/Logger.js';
import { composePage } from '../shared/ComposePage.js';
import { PersonLoading } from './PersonLoading.js';
import { PersonHero } from './PersonHero.js';
import { PersonRoles } from './PersonRoles.js';
import { PersonWorks } from './PersonWorks.js';
import { PersonNavigation } from './PersonNavigation.js';
import { PersonAdminMenu } from './PersonAdminMenu.js';
import { PersonRefresh } from './PersonRefresh.js';

const log = logger.create('PersonPage');

class PersonPage extends Page {
    constructor() {
        super();
        this._personId = null;
        this._person = null;
        this._items = [];
        this._grids = {}; // Store component instances
        // Active filter state: 'all' | 'movie' | 'tv' (matching Seerr person details)
        this._selectedFilter = 'all';
        // Cached user session information for privilege and policy verification
        this._currentUser = null;
        // Tracking state for modal transitions and focus restoration
        this._prevFocus = null;
        this._prevSection = null;
        this._isMoreMenuOpen = false;
        this._hasModifiedArtwork = false;
    }

    /**
     * Compatibility getter exposing the underlying person entity as standard item.
     * Allows shared modals (such as ImageEditorModal) to read item name and properties.
     *
     * @returns {Object|null} Person metadata object
     */
    get _item() {
        return this._person;
    }

    /**
     * Compatibility getter exposing person ID as itemId for shared modal workflows.
     *
     * @returns {string|null} Person identifier
     */
    get _itemId() {
        return this._personId;
    }

    onInit() {
        bindMediaActions(this, {
            groups: () => Object.values(this._grids).map((grid) => grid.items)
        });
        this._personId = this.params.id;

        if (!this._personId) {
            log.error('No person ID provided');
            router.back();
            return;
        }

        try {
            this._setupFocus();
            this._setupTooltipListener();
            this._loadPersonDetails();
        } catch (err) {
            log.error('onInit critical failure', err);
            this.showError('Critical Error: ' + err.message);
        }
    }

    /**
     * Determine the user's preferred tooltip presentation mode for action buttons.
     * Evaluates storage preference with fallback support for legacy boolean states.
     *
     * @returns {'hidden' | 'floating' | 'cards'} Resolved tooltip presentation style
     * @private
     */
    _getActionTooltipsMode() {
        return getActionTooltipsMode();
    }

    render() {
        // Resolve action tooltips display mode (floating text default, name cards, or hidden)
        const tooltipMode = this._getActionTooltipsMode();
        // Hide tooltips class used for layout adjustments when tooltips are disabled
        const tooltipsClass = tooltipMode === 'hidden' ? 'tooltips-disabled' : '';
        // Modifier class indicating whether floating or card style is active
        const tooltipModeClass = `tooltip-mode-${tooltipMode}`;

        return renderPersonShell({
            classes: ` ${tooltipsClass} ${tooltipModeClass}`,
            switcherId: ' id="person-tab-switcher-container"',
            actions: `<div class="person-actions-row" id="person-fav-actions">
                                <div class="action-btn-tooltip-bar style-${tooltipMode}" id="action-tooltip-bar">
                                    <span class="action-btn-tooltip-text" id="action-tooltip-text"></span>
                                </div>
                            </div>`
        });
    }

    /**
     * Binds click and remote activation handlers to the Tab Switcher buttons (All / Movies / Series).
     */
    _bindSwitcherEvents() {
        bindPersonSwitcher(this, () => this._renderWorks(), true);
    }

    _setupTooltipListener() {
        bindActionTooltips(this, {
            selector: '#person-fav-actions',
            liveBar: true,
            useTitle: true,
            initialTarget: () => {
                const actions = this.$('#person-fav-actions');
                const favorite = this._favBtn?.el || this.$('.favorite-btn');
                return document.activeElement && actions && actions.contains(document.activeElement)
                    ? document.activeElement
                    : favorite;
            }
        });
    }

    destroy() {
        this._isDestroyed = true;
        if (this._episodesTimer != null) clearTimeout(this._episodesTimer);
        this._episodesTimer = null;
        if (this._biographyFrame != null) cancelAnimationFrame(this._biographyFrame);
        this._biographyFrame = null;
        disposeActionTooltips(this);

        if (this._favBtn) {
            this._favBtn.destroy();
            this._favBtn = null;
        }

        // Clean up any open more-menu or refresh overlays
        if (this._isMoreMenuOpen) {
            const moreMenuOverlay = document.getElementById('details-more-menu');
            if (moreMenuOverlay) moreMenuOverlay.remove();
            focusManager.unregister('person-more-menu');
            focusManager.unregister('person-more-menu-actions');
            this._isMoreMenuOpen = false;
        }

        const refreshOverlay = document.getElementById('details-refresh-menu');
        if (refreshOverlay) {
            refreshOverlay.remove();
            focusManager.unregister('person-refresh-menu');
            focusManager.unregister('person-refresh-actions');
        }

        // Destroy sub-components
        Object.values(this._grids).forEach((comp) => comp.destroy());
        this._grids = {};
        super.destroy();
    }
}

composePage(
    PersonPage,
    PersonLoading,
    PersonHero,
    PersonRoles,
    PersonWorks,
    PersonNavigation,
    PersonAdminMenu,
    PersonRefresh
);

export default PersonPage;
