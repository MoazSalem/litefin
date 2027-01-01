import { initPerson, stopPerson } from '../person/PersonLifecycle.js';
import { destroyPersonGrids } from '../person/PersonGrids.js';
import { renderPersonShell } from '../person/PersonShell.js';
import { bindPersonSwitcher } from '../person/PersonSwitcher.js';
import Page from '../../Page.js';
import { logger } from '../../../utils/Logger.js';
import { composePage } from '../../shared/ComposePage.js';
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

    get _focusStateKey() {
        return `seerr:person:lastFocusedItem:${this._personId}`;
    }

    onInit() {
        initPerson(this, log);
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
        stopPerson(this);
        // Destroy all mounted grid components
        destroyPersonGrids(this);
        super.destroy();
    }
}

composePage(SeerrPersonPage, PersonLoading, PersonHero, PersonCredits, PersonWorks, PersonNavigation);

export default SeerrPersonPage;
