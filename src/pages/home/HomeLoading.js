import { eventBus } from '../../core/EventBus.js';

export const HomeLoading = {
    /**
     * Override Page.setLoading to suppress the premature app:hideSplash
     * that the base implementation emits when hiding the spinner.
     *
     * On the home page, the loading screen must stay visible until focus
     * has been placed on the correct row (handled in _tryInitializeFocus).
     * Revealing the UI before that causes a visible jump: the screen shows
     * with focus on row 1, then snaps to the restored row a frame later.
     *
     * The base setLoading(false) still removes the 'loading' CSS class so
     * the skeleton rows become interactive, but we swallow the hideSplash
     * event here and re-emit it ourselves at the end of _tryInitializeFocus.
     */
    setLoading(show) {
        if (!this.el) return;

        const isCurrentlyLoading = this.el.classList.contains('loading');

        if (show) {
            let loader = this.el.querySelector('.page-loading');
            if (!loader) {
                loader = document.createElement('div');
                loader.className = 'page-loading';
                loader.innerHTML = '<div class="loading-spinner"></div>';
                this.el.appendChild(loader);
            }
            if (!isCurrentlyLoading) {
                this.el.classList.add('loading');
            }
        } else if (isCurrentlyLoading) {
            // Remove loading class so the skeletons become interactive,
            // but do NOT emit app:hideSplash yet — that happens in
            // _tryInitializeFocus after the correct row is focused.
            this.el.classList.remove('loading');
        }
    },

    /**
     * Emit app:hideSplash exactly once.
     * Called either from _tryInitializeFocus (normal path, after focus is set)
     * or from error paths in the pipeline where no rows will ever render.
     */
    _hideSplash() {
        if (!this._splashHidden) {
            this._splashHidden = true;
            this.setLoading(false);
            eventBus.emit('app:hideSplash');
        }
    }
};
