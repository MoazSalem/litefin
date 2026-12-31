import { renderPersonShell } from '../person/PersonShell.js';
import { bindPersonSwitcher } from '../person/PersonSwitcher.js';
import Page from '../../Page.js';
import { bindMediaActions } from '../../../ui/MediaCardActions.js';
import { router } from '../../../core/Router.js';
import { logger } from '../../../utils/Logger.js';
import { composePage } from '../shared/ComposePage.js';
import { PersonLoading } from './PersonLoading.js';
import { PersonHero } from './PersonHero.js';
import { PersonCredits } from './PersonCredits.js';
import { PersonWorks } from './PersonWorks.js';
import { PersonNavigation } from './PersonNavigation.js';

const log = logger.create('SeerrPersonPage');

class SeerrPersonPage extends Page {
    constructor() {
        super();
        // The TMDB person identifier passed in route
        this._personId = null;
        // The normalized person entity returned by Seerr
        this._person = null;
        // Raw combined credits storage
        this._allCast = [];
        this._allCrew = [];
        // Active filter state: 'all' | 'movie' | 'tv'
        this._selectedFilter = 'all';
        // Sub-component instances for appearances and crew grids
        this._grids = {};
    }

    onInit() {
        bindMediaActions(this, {
            groups: () => Object.values(this._grids).map((grid) => grid.items)
        });
        this._personId = this.params.id;

        // Verify valid person ID parameter
        if (!this._personId) {
            log.error('No person ID provided in route params');
            router.back();
            return;
        }

        try {
            // Setup initial base focus section before fetching
            this._setupFocus();
            // Fetch person details and combined credits from Seerr
            this._loadPersonDetails();
        } catch (err) {
            log.error('SeerrPersonPage onInit failure', err);
            this.showError('Critical Error: ' + err.message);
        }
    }

    render() {
        return renderPersonShell();
    }

    /**
     * Binds click and keydown handlers on the Tab Switcher buttons (All / Movies / Series).
     */
    _bindSwitcherEvents() {
        bindPersonSwitcher(this, () => this._renderFilteredGrids(), false);
    }

    destroy() {
        this._isDestroyed = true;
        if (this._biographyFrame != null) cancelAnimationFrame(this._biographyFrame);
        this._biographyFrame = null;
        // Destroy all mounted grid components
        Object.values(this._grids).forEach((comp) => comp.destroy());
        this._grids = {};
        super.destroy();
    }
}

composePage(SeerrPersonPage, PersonLoading, PersonHero, PersonCredits, PersonWorks, PersonNavigation);

export default SeerrPersonPage;
