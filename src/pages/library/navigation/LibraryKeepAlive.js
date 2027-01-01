import { watchItemChanges, hasMetadataChanges, prepareCardUpdates } from '../../browse/shared/ItemChanges.js';
import { router } from '../../../core/Router.js';
import CardRenderer from '../../../utils/CardRenderer.js';
import { lazyLoader } from '../../../utils/LazyLoader.js';
import { loadVisibleLibraryPosters } from '../../../utils/LibraryPosterResume.js';
import { storage } from '../../../utils/StorageService.js';
import { eventBus } from '../../../core/EventBus.js';
import { log } from '../LibraryConfig.js';

export const LibraryKeepAlive = {
    /**
     * The library stays alive behind details/person/season pages so Back is
     * instant (follows the library cache preference, like today's Back restore).
     * @returns {boolean}
     */
    canKeepAlive(destPath = '') {
        // Not through playback: played state and progress in the grid would go stale
        if (destPath.indexOf('/player') === 0) return false;
        return !this._isDestroyed && storage.getItem('pref:disableLibraryCache') !== 'true';
    },

    /**
     * Leaving for a sub-page ends fast-scroll mode: its image hold is app-wide and
     * would keep the page opened on top from loading its first images.
     */
    onSuspend() {
        this._cancelPosterResume();
        this._cancelFastScroll();
        if (this._cancelDeferredRowLoad) {
            this._cancelDeferredRowLoad();
            this._cancelDeferredRowLoad = null;
        }
        this._deferredRowLoad = null;

        this._finishItemChanges = watchItemChanges(eventBus);
    },

    onResume() {
        const { userDataChanges, metadataIds, metadataAll } = this._stopWatchingWhileHidden();
        if (!userDataChanges && !metadataIds && !metadataAll) return;

        const items = this.state.items || [];
        const result =
            userDataChanges && prepareCardUpdates(userDataChanges, CardRenderer).patch(items, this.$('#library-grid'));
        const needsReload =
            metadataAll || result?.needsReload || (metadataIds && hasMetadataChanges(items, metadataIds));
        if (result?.patched || needsReload) CardRenderer.clearCache();

        if (needsReload && !this._isDestroyed) {
            this._loadItems().catch((err) => log.warn('Library targeted refresh on resume failed', err));
        }
    },

    /** @private */
    _stopWatchingWhileHidden() {
        const changes = this._finishItemChanges?.();
        this._finishItemChanges = null;
        return changes || {};
    },

    /** Re-arm visible poster loading without route reload, scroll or focus changes. */
    _schedulePosterResume() {
        this._cancelPosterResume();
        const run = () => {
            if (this._isDestroyed || this._suspended || document.hidden || router.getCurrentPage() !== this) return;
            const grid = this.$('#library-grid');
            const viewport = this.$('#library-scroll-container') || this.el?.querySelector('.page-content');
            if (!grid || !viewport || !grid.isConnected) return;
            loadVisibleLibraryPosters(grid, viewport, lazyLoader, window.innerWidth, window.innerHeight);
        };
        // The first frame can still have stale layout after webOS foregrounds
        // the app. A second frame and one bounded retry also cover late images.
        this._posterResumeFrame = requestAnimationFrame(() => {
            this._posterResumeFrame = requestAnimationFrame(() => {
                this._posterResumeFrame = null;
                run();
            });
        });
        this._posterResumeTimer = setTimeout(() => {
            this._posterResumeTimer = null;
            run();
        }, 500);
    },

    _cancelPosterResume() {
        if (this._posterResumeFrame != null) cancelAnimationFrame(this._posterResumeFrame);
        if (this._posterResumeTimer != null) clearTimeout(this._posterResumeTimer);
        this._posterResumeFrame = null;
        this._posterResumeTimer = null;
    }
};
