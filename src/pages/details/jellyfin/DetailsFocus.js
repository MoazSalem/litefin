import { updateOverviewButton } from '../shared/DetailsOverview.js';
import { focusManager } from '../../../ui/FocusManager.js';
import DescriptionModal from '../../../components/DescriptionModal.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('DetailsPage');

export const DetailsFocus = {
    _setupFocus() {
        // ====================================================================
        // Details Page Primary Actions Focus Registration
        // ====================================================================
        // We register the actions section using a 'grid' orientation,
        // On smaller displays or layouts with wrapped buttons, a strict horizontal
        // orientation forces users to navigate linearly and skips wrapped elements
        // when pressing vertical keys (UP/DOWN).
        // Using 'grid' delegates movement to the SpatialNavigator, allowing the D-pad
        // to move naturally between wrapped rows of action buttons.
        // ====================================================================
        this.registerFocusSection('details-actions', this.$('#actions'), {
            orientation: 'grid',
            leaveUp: null, // Boundary at the top of the page
            leaveDown: null, // Dynamically chained based on sibling visibility
            leaveLeft: 'sidebar',
            // Landing priority: always favor primary action (Play or Resume)
            // when entering this section to keep interaction flow consistent.
            defaultFocusSelector: '.resume-btn:not(.hidden), .play-btn'
        });

        // Set the primary actions row as the initial active focus section
        this.setActiveSection('details-actions');
    },

    /**
     * Focus the Resume button if the item has playback progress and the button
     * is visible. Returns whether focus was actually forced.
     */
    _focusResumeButton() {
        if (!(this._item.UserData?.PlaybackPositionTicks > 0)) return false;

        const resumeBtn = this.$('.resume-btn');
        if (!resumeBtn || resumeBtn.classList.contains('hidden')) return false;

        log.info('Forcing focus to Resume button');
        focusManager.focusElement(resumeBtn);
        return true;
    },

    /**
     * Opens the full overview description in a scrollable dialog modal.
     */
    _showFullOverview() {
        if (!this._item) return;

        DescriptionModal.show(
            {
                title: this._item.Name,
                overview: this._item.Overview
            },
            this
        );
    },

    _checkOverviewTruncation() {
        const overviewEl = this.$('.overview-text');
        const seeMoreBtn = this.$('.see-more-btn');

        if (!overviewEl || !seeMoreBtn) return;

        const shouldShow = updateOverviewButton(overviewEl, seeMoreBtn);

        // If content height exceeds container bounds OR always-show option is enabled with text, expose button
        if (shouldShow) {
            seeMoreBtn.style.display = 'block';

            // 1. Determine what is below the See More button
            const nextSection = this._getNextVisibleSection('details-see-more');
            const downTarget = nextSection ? nextSection.targetName : null;

            // 2. Register See More Section
            this.registerFocusSection('details-see-more', this.$('.details-overview'), {
                orientation: 'vertical',
                leaveUp: 'details-actions',
                leaveDown: downTarget
            });

            // 3. Link Actions -> See More
            this._updateLeaveDown('details-actions', 'details-see-more');
        } else {
            // Unclamped or short overview does not require truncation expansion
            seeMoreBtn.style.display = 'none';
        }
    }
};
