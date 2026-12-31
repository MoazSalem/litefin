import { router } from '../../../core/Router.js';
import { eventBus } from '../../../core/EventBus.js';
import { prewarmManager } from '../../../player/core/PrewarmManager.js';
import { themeSongPlayer } from '../../../utils/ThemeSongPlayer.js';
import { disposeActionTooltips } from '../shared/DetailsTooltips.js';

export function disposeDetails(page) {
    // --------------------------------------------------------------------
    // Flag this instance as destroyed.
    // This acts as a circuit breaker for any pending, asynchronous API calls
    // (such as getThemeMedia) resolving after page exit, preventing audio
    // race conditions from launching theme playback in the background.
    // --------------------------------------------------------------------
    page._isDestroyed = true;
    if (page._trailerTimer != null) clearTimeout(page._trailerTimer);
    page._trailerTimer = null;
    if (page._cancelRowWarm) page._cancelRowWarm();
    page._cancelRowWarm = null;
    page._rowWarmQueue = null;
    page._virtualRows = null;

    // --------------------------------------------------------------------
    // Stop background ambient theme score loop playback.
    // Elegant Sustain Logic: If the next destination is also a DetailsPage
    // (e.g. going from a Series details to a Season/Episode details, or back),
    // we defer stopping by a 2.0-second grace period. If the new page shares
    // the same theme song (common parent owner), the play command cancels
    // this deferred stop and playback continues seamlessly without a single
    // audio hiccup! Otherwise, if we are leaving details entirely, stop and
    // fade out immediately.
    // --------------------------------------------------------------------
    const nextPath = router.getCurrentPath?.() || '';
    const isNextDetails = nextPath.startsWith('/details/');

    if (isNextDetails) {
        themeSongPlayer.stopDeferred(2000);
    } else {
        themeSongPlayer.stop();
    }

    disposeActionTooltips(page);

    if (page._header) {
        page._header.destroy();
        page._header = null;
    }
    if (page._favBtn) {
        page._favBtn.destroy();
        page._favBtn = null;
    }

    // Release cached backdrop URL reference
    page._backdropUrl = null;

    if (page._isRichMetaActive) {
        page._deactivateRichMeta();
    }

    if (page._playlistGrid) {
        page._playlistGrid.destroy();
        page._playlistGrid = null;
    }
    if (page._songsGrid) {
        page._songsGrid.destroy();
        page._songsGrid = null;
    }
    if (page._episodeGrid) {
        page._episodeGrid.destroy();
        page._episodeGrid = null;
    }

    if (page._onRemoteUserDataChanged) {
        eventBus.off('remote:userdatachanged', page._onRemoteUserDataChanged);
        page._onRemoteUserDataChanged = null;
    }

    // Clean up anime marker update subscription
    if (page._markerUnsub) {
        page._markerUnsub();
        page._markerUnsub = null;
    }

    const currentPath = router.getCurrentPath?.() || '';
    if (!currentPath.startsWith('/player')) {
        prewarmManager.clear();
    }
}
