import { restoreCardFocus } from '../shared/CardFocus.js';
import { seerr } from '../../../api/seerrClient.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('SeerrPersonPage');

export const PersonLoading = {
    /**
     * Loads the person details, biography, and filmography credits from Seerr.
     */
    async _loadPersonDetails() {
        this.setLoading(true);

        try {
            // ────────────────────────────────────────────────────────────
            // 1. Fetch person data from Seerr plugin endpoint
            // ────────────────────────────────────────────────────────────
            this._person = await seerr.person(this._personId);
            if (this._isDestroyed) return;
            this.title = this._person.name || this._person.Name || 'Person';

            // Store raw cast and crew lists for interactive filtering with fallbacks
            const raw = this._person.raw || this._person;
            const rawCredits =
                this._person.combinedCredits || raw.combinedCredits || raw.combined_credits || raw.credits || {};

            this._allCast =
                rawCredits.cast || rawCredits.Cast || raw.cast || raw.Cast || this._person.appearances || [];

            this._allCrew = rawCredits.crew || rawCredits.Crew || raw.crew || raw.Crew || [];

            // ────────────────────────────────────────────────────────────
            // 2. Render header info and profile poster
            // ────────────────────────────────────────────────────────────
            this._renderPersonInfo();

            // Set dynamic background backdrop using popular work or profile
            this._setSmartBackdrop();

            // ────────────────────────────────────────────────────────────
            // 3. Render Works grids (Appearances & Crew) for initial filter
            // ────────────────────────────────────────────────────────────
            this._renderFilteredGrids();

            // ────────────────────────────────────────────────────────────
            // 4. Bind interactive events to Tab Switcher buttons
            // ────────────────────────────────────────────────────────────
            this._bindSwitcherEvents();

            this.setLoading(false);
        } catch (error) {
            if (this._isDestroyed) return;
            log.error('Failed to load Seerr person details', error);
            this.showError('Failed to load person details');
            this.setLoading(false);
        }

        // ────────────────────────────────────────────────────────────
        // 5. Restore previous focus position on back navigation
        // ────────────────────────────────────────────────────────────
        requestAnimationFrame(() => {
            if (this._isDestroyed) return;
            if (!restoreCardFocus(this)) this.setActiveSection('person-tab-switcher');
        });
    }
};
