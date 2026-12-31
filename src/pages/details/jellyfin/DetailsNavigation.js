import { focusManager } from '../../../ui/FocusManager.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('DetailsPage');

// Both traversal directions use the same visibility predicates. The order used
// to re-register sections is independent (notably for the songs grid).
function adjacentSection(page, currentSectionName, step) {
    // Helper to check if a section exists and is not hidden
    const isNotHidden = (id) => {
        const el = page.$(id);
        return el && !el.classList.contains('hidden');
    };

    const sections = [
        // Actions is always first and visible - needed so we can find what's after it
        { name: 'details-actions', elementId: '#actions', isVisible: () => true },
        {
            name: 'details-see-more',
            elementId: '#details-overview',
            isVisible: () => page.$('.see-more-btn')?.style?.display !== 'none'
        },
        { name: 'details-rich-meta', elementId: '#rich-meta', isVisible: () => !!page.$('#rich-meta')?.innerHTML },
        // Collection rows (BoxSet contents)
        {
            name: 'collection-movies-section',
            elementId: '#collection-movies-row',
            isVisible: () => isNotHidden('#collection-movies-section')
        },
        {
            name: 'collection-shows-section',
            elementId: '#collection-shows-row',
            isVisible: () => isNotHidden('#collection-shows-section')
        },
        {
            name: 'collection-episodes-section',
            elementId: '#collection-episodes-row',
            isVisible: () => isNotHidden('#collection-episodes-section')
        },
        {
            name: 'collection-videos-section',
            elementId: '#collection-videos-row',
            isVisible: () => isNotHidden('#collection-videos-section')
        },
        {
            name: 'collection-albums-section',
            elementId: '#collection-albums-row',
            isVisible: () => isNotHidden('#collection-albums-section')
        },
        {
            name: 'collection-books-section',
            elementId: '#collection-books-row',
            isVisible: () => isNotHidden('#collection-books-section')
        },
        {
            name: 'collection-subcollections-section',
            elementId: '#collection-subcollections-row',
            isVisible: () => isNotHidden('#collection-subcollections-section')
        },
        {
            name: 'collection-other-section',
            elementId: '#collection-other-row',
            isVisible: () => isNotHidden('#collection-other-section')
        },
        // Playlist items — shown when the item is of Type 'Playlist'
        {
            name: 'details-playlist-items',
            elementId: '#playlist-items-list',
            isVisible: () => isNotHidden('#playlist-items-section')
        },
        // Standard content rows
        { name: 'details-next-up', elementId: '#next-up-row', isVisible: () => isNotHidden('#next-up-section') },
        { name: 'details-seasons', elementId: '#seasons-row', isVisible: () => isNotHidden('#seasons-section') },
        {
            name: 'details-episodes',
            elementId: '#episodes-list',
            isVisible: () => isNotHidden('#episodes-section')
        },
        {
            name: 'more-from-season-section',
            elementId: '#more-from-season-row',
            isVisible: () => isNotHidden('#more-from-season-section')
        },
        // Additional video parts (multi-part movies/videos)
        {
            name: 'details-additional-parts',
            elementId: '#additional-parts-row',
            isVisible: () => isNotHidden('#additional-parts-section')
        },
        { name: 'details-people', elementId: '#people-row', isVisible: () => isNotHidden('#people-section') },
        {
            name: 'details-special-features',
            elementId: '#special-features-row',
            isVisible: () => isNotHidden('#special-features-section')
        },
        {
            name: 'details-songs',
            elementId: '#songs-list',
            isVisible: () => isNotHidden('#songs-section')
        },
        {
            name: 'artists-section',
            elementId: '#artists-row',
            isVisible: () => isNotHidden('#artists-section')
        },
        {
            name: 'guest-stars-section',
            elementId: '#guest-stars-row',
            isVisible: () => isNotHidden('#guest-stars-section')
        },
        {
            name: 'details-item-collections',
            elementId: '#item-collections-row',
            isVisible: () => isNotHidden('#item-collections-section')
        },
        { name: 'details-similar', elementId: '#similar-row', isVisible: () => isNotHidden('#similar-section') },
        {
            name: 'details-seerr-recommendations',
            elementId: '#seerr-recommendations-row',
            isVisible: () => isNotHidden('#seerr-recommendations-section')
        }
    ];

    const current = sections.findIndex((section) => section.name === currentSectionName);
    if (current === -1) return null;
    for (let index = current + step; index >= 0 && index < sections.length; index += step) {
        const section = sections[index];
        if (section.isVisible()) return { targetName: section.name, elementId: section.elementId };
    }
    return null;
}

export const DetailsNavigation = {
    /**
     * Rebuilds the entire navigation chain after all sections have been rendered.
     * This ensures visibility checks are accurate since DOM is fully updated.
     */
    _rebuildNavigationChain() {
        // Get all registered sections and rebuild their leaveUp/leaveDown links
        const sectionOrder = [
            'details-actions',
            'details-see-more',
            'details-rich-meta',
            'collection-movies-section',
            'collection-shows-section',
            'collection-episodes-section',
            'collection-videos-section',
            'collection-albums-section',
            'collection-books-section',
            'collection-subcollections-section',
            'collection-other-section',
            'details-playlist-items', // Playlist items grid (Playlist type)
            'details-next-up',
            'details-seasons',
            'details-episodes',
            'details-songs',
            'more-from-season-section',
            'details-additional-parts', // Multi-part movie/video section
            'details-people',
            'details-special-features',
            'artists-section',
            'guest-stars-section',
            'details-item-collections',
            'details-similar',
            'details-seerr-recommendations'
        ];

        // For each section that exists, update its links
        for (const sectionName of sectionOrder) {
            const config = focusManager.getSectionConfig(sectionName);
            if (!config) continue;

            // Calculate correct up/down links based on current DOM state
            const prev = this._getPreviousVisibleSection(sectionName);
            const next = this._getNextVisibleSection(sectionName);

            config.leaveUp = prev ? prev.targetName : null;
            config.leaveDown = next ? next.targetName : null;

            // Re-register with updated links
            focusManager.register(sectionName, config.container, config);
        }

        log.debug('Navigation chain rebuilt after DOM ready');
    },

    _getNextVisibleSection(currentSectionName) {
        return adjacentSection(this, currentSectionName, 1);
    },

    _getPreviousVisibleSection(currentSectionName) {
        return adjacentSection(this, currentSectionName, -1);
    },

    _updateLeaveDown(sectionName, targetName) {
        const config = focusManager.getSectionConfig(sectionName);
        if (!config) return;

        // ONLY update leaveDown - do NOT touch leaveUp!
        // leaveUp is set correctly during initial section registration.
        // This function is specifically for linking DOWN direction.
        const next = this._getNextVisibleSection(sectionName);
        config.leaveDown = targetName || (next ? next.targetName : null);

        // Re-register to apply changes (preserves existing leaveUp)
        focusManager.register(sectionName, config.container, config);
    }
};
